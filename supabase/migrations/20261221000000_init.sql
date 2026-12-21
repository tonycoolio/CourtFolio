-- CourtFolio: club court booking schema for Supabase (Postgres).
--
-- Design notes
-- * Every club is a tenant. Users belong to clubs through club_members with a role
--   (admin | member) and a status (pending | active | suspended).
-- * Clients never write bookings directly. All writes go through SECURITY DEFINER
--   functions (book_court, cancel_booking, block_court, ...) that enforce club rules.
-- * Double booking is impossible at the database level: an exclusion constraint
--   forbids two confirmed bookings on the same court with overlapping times.

create extension if not exists btree_gist;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.member_role as enum ('admin', 'member');
create type public.member_status as enum ('pending', 'active', 'suspended');
create type public.booking_kind as enum ('member', 'block');
create type public.booking_status as enum ('confirmed', 'cancelled');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  email text,
  created_at timestamptz not null default now()
);

create table public.clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 80),
  timezone text not null default 'UTC',
  join_code text not null unique,
  -- Booking rules
  open_time time not null default '07:00',
  close_time time not null default '22:00',
  slot_minutes int not null default 60 check (slot_minutes in (15, 30, 45, 60, 90, 120)),
  max_advance_days int not null default 7 check (max_advance_days between 0 and 365),
  max_active_bookings int not null default 2 check (max_active_bookings between 1 and 50),
  cancel_cutoff_minutes int not null default 60 check (cancel_cutoff_minutes between 0 and 10080),
  require_approval boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (open_time < close_time)
);

create table public.club_members (
  club_id uuid not null references public.clubs (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.member_role not null default 'member',
  status public.member_status not null default 'pending',
  created_at timestamptz not null default now(),
  primary key (club_id, user_id)
);
create index club_members_user_idx on public.club_members (user_id);

create table public.courts (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 40),
  surface text not null default '',
  is_active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create index courts_club_idx on public.courts (club_id);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  court_id uuid not null references public.courts (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete cascade,
  kind public.booking_kind not null default 'member',
  status public.booking_status not null default 'confirmed',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  check (starts_at < ends_at),
  check (kind = 'block' or user_id is not null),
  constraint bookings_no_overlap exclude using gist (
    court_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (status = 'confirmed')
);
create index bookings_club_time_idx on public.bookings (club_id, starts_at);
create index bookings_user_idx on public.bookings (user_id, starts_at);

-- ---------------------------------------------------------------------------
-- Helpers (SECURITY DEFINER so RLS policies can call them without recursion)
-- ---------------------------------------------------------------------------
create or replace function public.is_club_member(p_club uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from club_members
    where club_id = p_club and user_id = auth.uid() and status = 'active'
  );
$$;

create or replace function public.is_club_admin(p_club uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from club_members
    where club_id = p_club and user_id = auth.uid() and status = 'active' and role = 'admin'
  );
$$;

create or replace function public.shares_club_with(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from club_members me
    join club_members them on them.club_id = me.club_id
    where me.user_id = auth.uid() and me.status = 'active' and them.user_id = p_user
  );
$$;

create or replace function public.generate_join_code()
returns text language sql volatile as $$
  -- 8 chars, no ambiguous characters (0/O, 1/I/L)
  select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + floor(random() * 31)::int, 1), '')
  from generate_series(1, 8);
$$;

-- Create a profile row whenever a user signs up.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, full_name, email)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''), new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.clubs enable row level security;
alter table public.club_members enable row level security;
alter table public.courts enable row level security;
alter table public.bookings enable row level security;

-- profiles: see yourself and people in your clubs; edit only yourself.
create policy profiles_select on public.profiles for select
  using (id = auth.uid() or public.shares_club_with(id));
create policy profiles_update on public.profiles for update
  using (id = auth.uid()) with check (id = auth.uid());

-- clubs: visible to anyone with a membership row (pending members see the name);
-- rules editable by admins. Creation goes through create_club().
create policy clubs_select on public.clubs for select
  using (exists (select 1 from public.club_members m
                 where m.club_id = clubs.id and m.user_id = auth.uid()));
create policy clubs_update on public.clubs for update
  using (public.is_club_admin(id)) with check (public.is_club_admin(id));

-- club_members: see your own rows and fellow active members; admins manage.
create policy members_select on public.club_members for select
  using (user_id = auth.uid() or public.is_club_member(club_id));
create policy members_admin_update on public.club_members for update
  using (public.is_club_admin(club_id)) with check (public.is_club_admin(club_id));
create policy members_delete on public.club_members for delete
  using (user_id = auth.uid() or public.is_club_admin(club_id));

-- courts: active members read; admins write.
create policy courts_select on public.courts for select
  using (public.is_club_member(club_id));
create policy courts_admin_insert on public.courts for insert
  with check (public.is_club_admin(club_id));
create policy courts_admin_update on public.courts for update
  using (public.is_club_admin(club_id)) with check (public.is_club_admin(club_id));
create policy courts_admin_delete on public.courts for delete
  using (public.is_club_admin(club_id));

-- bookings: active members read the club schedule. Writes only via functions.
create policy bookings_select on public.bookings for select
  using (public.is_club_member(club_id));

-- Admins must not be able to demote or remove the last admin of a club.
create or replace function public.protect_last_admin()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_club uuid := old.club_id;
  v_admins int;
begin
  if old.role = 'admin' and old.status = 'active'
     and (tg_op = 'DELETE' or new.role <> 'admin' or new.status <> 'active') then
    select count(*) into v_admins from club_members
      where club_id = v_club and role = 'admin' and status = 'active' and user_id <> old.user_id;
    -- Allow when the whole club is being deleted (cascade).
    if v_admins = 0 and exists (select 1 from clubs where id = v_club) then
      raise exception 'A club must keep at least one admin' using errcode = 'P0001';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

create trigger club_members_protect_last_admin
  before update or delete on public.club_members
  for each row execute function public.protect_last_admin();

-- ---------------------------------------------------------------------------
-- Functions called by the app (RPC)
-- ---------------------------------------------------------------------------

-- Create a club; the caller becomes its first admin.
create or replace function public.create_club(p_name text, p_timezone text default 'UTC')
returns public.clubs language plpgsql security definer set search_path = public as $$
declare
  v_club clubs;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not exists (select 1 from pg_timezone_names where name = p_timezone) then
    raise exception 'Unknown time zone: %', p_timezone;
  end if;
  insert into clubs (name, timezone, join_code, created_by)
  values (trim(p_name), p_timezone, generate_join_code(), auth.uid())
  returning * into v_club;
  insert into club_members (club_id, user_id, role, status)
  values (v_club.id, auth.uid(), 'admin', 'active');
  return v_club;
end;
$$;

-- Join a club with its code. Status depends on the club's require_approval rule.
create or replace function public.join_club(p_code text)
returns public.club_members language plpgsql security definer set search_path = public as $$
declare
  v_club clubs;
  v_row club_members;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  select * into v_club from clubs where join_code = upper(trim(p_code));
  if not found then raise exception 'No club found for that code'; end if;

  select * into v_row from club_members where club_id = v_club.id and user_id = auth.uid();
  if found then
    if v_row.status = 'suspended' then
      raise exception 'Your membership of this club is suspended';
    end if;
    return v_row;
  end if;

  insert into club_members (club_id, user_id, role, status)
  values (v_club.id, auth.uid(), 'member',
          case when v_club.require_approval then 'pending'::member_status else 'active'::member_status end)
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.regenerate_join_code(p_club uuid)
returns text language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if not is_club_admin(p_club) then raise exception 'Only club admins can do this'; end if;
  update clubs set join_code = generate_join_code() where id = p_club returning join_code into v_code;
  return v_code;
end;
$$;

-- Book one slot on a court. The slot length is the club's slot_minutes.
create or replace function public.book_court(p_court uuid, p_starts_at timestamptz)
returns public.bookings language plpgsql security definer set search_path = public as $$
declare
  v_court courts;
  v_club clubs;
  v_ends timestamptz;
  v_local_start timestamp;
  v_local_end timestamp;
  v_minutes_from_open int;
  v_active int;
  v_row bookings;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;

  select * into v_court from courts where id = p_court;
  if not found or not v_court.is_active then raise exception 'Court is not available'; end if;
  select * into v_club from clubs where id = v_court.club_id;

  if not is_club_member(v_club.id) then
    raise exception 'You must be an active member of this club to book';
  end if;

  v_ends := p_starts_at + make_interval(mins => v_club.slot_minutes);
  v_local_start := p_starts_at at time zone v_club.timezone;
  v_local_end := v_ends at time zone v_club.timezone;

  if p_starts_at < now() then raise exception 'That time has already passed'; end if;
  if v_local_start::date > (now() at time zone v_club.timezone)::date + v_club.max_advance_days then
    raise exception 'Bookings open % day(s) in advance', v_club.max_advance_days;
  end if;
  if v_local_start::time < v_club.open_time
     or v_local_end::date <> v_local_start::date
     or v_local_end::time > v_club.close_time then
    raise exception 'Outside club opening hours';
  end if;
  v_minutes_from_open := extract(epoch from (v_local_start::time - v_club.open_time))::int / 60;
  if v_minutes_from_open % v_club.slot_minutes <> 0 or extract(second from v_local_start) <> 0 then
    raise exception 'Bookings must start on a slot boundary';
  end if;

  -- Serialise bookings per member so the active-booking limit cannot be raced.
  perform pg_advisory_xact_lock(hashtextextended(v_club.id::text || auth.uid()::text, 0));
  select count(*) into v_active from bookings
    where club_id = v_club.id and user_id = auth.uid()
      and status = 'confirmed' and kind = 'member' and ends_at > now();
  if v_active >= v_club.max_active_bookings then
    raise exception 'You already have % upcoming booking(s), the club limit', v_active;
  end if;

  begin
    insert into bookings (club_id, court_id, user_id, kind, starts_at, ends_at)
    values (v_club.id, v_court.id, auth.uid(), 'member', p_starts_at, v_ends)
    returning * into v_row;
  exception when exclusion_violation then
    raise exception 'Sorry, that slot has just been taken';
  end;
  return v_row;
end;
$$;

-- Cancel a booking. Members can cancel their own before the cutoff; admins any time.
create or replace function public.cancel_booking(p_booking uuid)
returns public.bookings language plpgsql security definer set search_path = public as $$
declare
  v_row bookings;
  v_club clubs;
begin
  select * into v_row from bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  select * into v_club from clubs where id = v_row.club_id;

  if not is_club_admin(v_club.id) then
    if v_row.user_id is distinct from auth.uid() then
      raise exception 'You can only cancel your own bookings';
    end if;
    if v_row.starts_at - make_interval(mins => v_club.cancel_cutoff_minutes) < now() then
      raise exception 'Too late to cancel (cutoff is % minutes before start)', v_club.cancel_cutoff_minutes;
    end if;
  end if;
  if v_row.status = 'cancelled' then return v_row; end if;

  update bookings set status = 'cancelled', cancelled_at = now()
    where id = p_booking returning * into v_row;
  return v_row;
end;
$$;

-- Admins block a court for maintenance, coaching, events, etc.
create or replace function public.block_court(
  p_court uuid, p_starts_at timestamptz, p_ends_at timestamptz, p_note text default ''
) returns public.bookings language plpgsql security definer set search_path = public as $$
declare
  v_court courts;
  v_row bookings;
begin
  select * into v_court from courts where id = p_court;
  if not found then raise exception 'Court not found'; end if;
  if not is_club_admin(v_court.club_id) then raise exception 'Only club admins can do this'; end if;
  begin
    insert into bookings (club_id, court_id, user_id, kind, starts_at, ends_at, note)
    values (v_court.club_id, v_court.id, auth.uid(), 'block', p_starts_at, p_ends_at, coalesce(p_note, ''))
    returning * into v_row;
  exception when exclusion_violation then
    raise exception 'That time overlaps an existing booking; cancel it first';
  end;
  return v_row;
end;
$$;

-- App Store guideline 5.1.1(v): users must be able to delete their account in-app.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, auth as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  if exists (
    select 1 from club_members m
    where m.user_id = v_uid and m.role = 'admin' and m.status = 'active'
      and not exists (select 1 from club_members o
                      where o.club_id = m.club_id and o.user_id <> v_uid
                        and o.role = 'admin' and o.status = 'active')
      and exists (select 1 from club_members o where o.club_id = m.club_id and o.user_id <> v_uid)
  ) then
    raise exception 'You are the only admin of a club with other members. Make someone else an admin first.';
  end if;
  -- Clubs where the user is the only member are removed with the account.
  delete from clubs c where exists (
    select 1 from club_members m where m.club_id = c.id and m.user_id = v_uid and m.role = 'admin')
    and not exists (select 1 from club_members o where o.club_id = c.id and o.user_id <> v_uid);
  delete from auth.users where id = v_uid;
end;
$$;

-- Only signed-in users may call the RPCs.
revoke execute on function public.create_club(text, text) from public, anon;
revoke execute on function public.join_club(text) from public, anon;
revoke execute on function public.regenerate_join_code(uuid) from public, anon;
revoke execute on function public.book_court(uuid, timestamptz) from public, anon;
revoke execute on function public.cancel_booking(uuid) from public, anon;
revoke execute on function public.block_court(uuid, timestamptz, timestamptz, text) from public, anon;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.create_club(text, text) to authenticated;
grant execute on function public.join_club(text) to authenticated;
grant execute on function public.regenerate_join_code(uuid) to authenticated;
grant execute on function public.book_court(uuid, timestamptz) to authenticated;
grant execute on function public.cancel_booking(uuid) to authenticated;
grant execute on function public.block_court(uuid, timestamptz, timestamptz, text) to authenticated;
grant execute on function public.delete_my_account() to authenticated;

-- Realtime: let the schedule update live when someone else books.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.bookings;
  end if;
end $$;
