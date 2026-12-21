-- Membership tiers. Every member of a club has a tier:
--   peak     - can book any slot (the default, so clubs that don't use tiers are unaffected)
--   off_peak - cannot book slots that overlap the club's peak hours
-- Club admins set each member's tier and the club's peak hours. Admins are members too,
-- so the rule applies to their own bookings as well. More tiers can be added later with
-- ALTER TYPE ... ADD VALUE.

create type public.member_tier as enum ('peak', 'off_peak');

alter table public.club_members
  add column tier public.member_tier not null default 'peak';

-- Peak hours: one row per window, e.g. Mon–Fri 17:00–21:00, Sat–Sun 08:00–13:00.
-- Days are ISO weekdays (1 = Monday ... 7 = Sunday) in the club's time zone.
create table public.club_peak_periods (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.clubs (id) on delete cascade,
  days smallint[] not null check (cardinality(days) between 1 and 7 and days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  start_time time not null,
  end_time time not null,
  created_at timestamptz not null default now(),
  check (start_time < end_time)
);
create index club_peak_periods_club_idx on public.club_peak_periods (club_id);

alter table public.club_peak_periods enable row level security;
create policy peak_select on public.club_peak_periods for select
  using (public.is_club_member(club_id));
create policy peak_admin_insert on public.club_peak_periods for insert
  with check (public.is_club_admin(club_id));
create policy peak_admin_update on public.club_peak_periods for update
  using (public.is_club_admin(club_id)) with check (public.is_club_admin(club_id));
create policy peak_admin_delete on public.club_peak_periods for delete
  using (public.is_club_admin(club_id));

-- Whether a booking from p_starts to p_ends overlaps any of the club's peak hours.
-- Mirrors isPeakSlot() in src/lib/time.ts, which the app uses for display.
create or replace function public.is_peak_slot(p_club uuid, p_starts timestamptz, p_ends timestamptz)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from clubs c
    join club_peak_periods p on p.club_id = c.id
    where c.id = p_club
      and extract(isodow from (p_starts at time zone c.timezone))::smallint = any (p.days)
      and p.start_time < (p_ends at time zone c.timezone)::time
      and p.end_time > (p_starts at time zone c.timezone)::time
  );
$$;

-- book_court: as before, plus the off-peak rule.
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

  if (select tier from club_members where club_id = v_club.id and user_id = auth.uid()) = 'off_peak'
     and is_peak_slot(v_club.id, p_starts_at, v_ends) then
    raise exception 'Peak-time slots are for peak members. Ask a club admin about changing your membership.';
  end if;

  if v_court.price_cents > 0 and not exists (
    select 1 from club_payment_accounts where club_id = v_club.id and charges_enabled
  ) then
    raise exception 'This club is not set up to take payments yet. Please ask a club admin.';
  end if;

  -- Serialise bookings per member so the active-booking limit cannot be raced.
  perform pg_advisory_xact_lock(hashtextextended(v_club.id::text || auth.uid()::text, 0));
  perform release_expired_holds(v_court.id, auth.uid());
  select count(*) into v_active from bookings
    where club_id = v_club.id and user_id = auth.uid()
      and status in ('confirmed', 'pending_payment') and kind = 'member' and ends_at > now();
  if v_active >= v_club.max_active_bookings then
    raise exception 'You already have % upcoming booking(s), the club limit', v_active;
  end if;

  begin
    insert into bookings (club_id, court_id, user_id, kind, starts_at, ends_at,
                          status, price_cents, currency, hold_expires_at)
    values (v_club.id, v_court.id, auth.uid(), 'member', p_starts_at, v_ends,
            case when v_court.price_cents > 0 then 'pending_payment'::booking_status else 'confirmed'::booking_status end,
            v_court.price_cents,
            case when v_court.price_cents > 0 then v_club.currency end,
            case when v_court.price_cents > 0 then now() + interval '35 minutes' end)
    returning * into v_row;
  exception when exclusion_violation then
    raise exception 'Sorry, that slot has just been taken';
  end;
  return v_row;
end;
$$;
