-- Court fees, paid by card through Stripe Checkout. Each club connects its own Stripe
-- account (Stripe Connect, Express) and receives the money directly.
--
-- Flow: book_court() on a priced court creates a 'pending_payment' booking that holds the
-- slot for 35 minutes. The `payments` edge function opens Stripe Checkout for it; the
-- `stripe-webhook` edge function calls mark_booking_paid() when payment succeeds.
-- Cancelling a paid booking sets refund_status = 'requested'; the `payments` edge
-- function then issues the Stripe refund and calls mark_booking_refunded().

-- Prices -----------------------------------------------------------------------
alter table public.clubs
  add column currency text not null default 'gbp' check (currency ~ '^[a-z]{3}$');

-- Price per booking slot, in the currency's minor unit (pence, cents). 0 = free.
alter table public.courts
  add column price_cents int not null default 0 check (price_cents between 0 and 1000000);

-- Stripe connection per club. Written only by the edge functions (service role), so club
-- admins cannot point payouts at an arbitrary account or mark payments as enabled.
create table public.club_payment_accounts (
  club_id uuid primary key references public.clubs (id) on delete cascade,
  stripe_account_id text not null unique,
  charges_enabled boolean not null default false,
  details_submitted boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.club_payment_accounts enable row level security;
create policy payment_accounts_select on public.club_payment_accounts for select
  using (public.is_club_member(club_id));

-- Payment details on bookings ----------------------------------------------------
alter table public.bookings
  add column price_cents int not null default 0,
  add column currency text,
  add column hold_expires_at timestamptz,
  add column paid_at timestamptz,
  add column stripe_checkout_session_id text,
  add column stripe_payment_intent_id text,
  add column refund_status text check (refund_status in ('requested', 'refunded', 'failed')),
  add column refunded_at timestamptz;
create index bookings_refunds_idx on public.bookings (refund_status) where refund_status = 'requested';
create index bookings_holds_idx on public.bookings (hold_expires_at) where status = 'pending_payment';

-- A held slot blocks others just like a confirmed one.
alter table public.bookings drop constraint bookings_no_overlap;
alter table public.bookings add constraint bookings_no_overlap exclude using gist (
  court_id with =,
  tstzrange(starts_at, ends_at, '[)') with &&
) where (status in ('confirmed', 'pending_payment'));

-- Lapsed holds are released whenever someone books, so no background job is needed.
create or replace function public.release_expired_holds(p_court uuid, p_user uuid)
returns void language sql security definer set search_path = public as $$
  update bookings set status = 'expired'
  where status = 'pending_payment' and hold_expires_at <= now()
    and (court_id = p_court or user_id = p_user);
$$;
revoke execute on function public.release_expired_holds(uuid, uuid) from public, anon, authenticated;

-- book_court: as before, plus payment holds for priced courts --------------------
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

-- block_court: release lapsed holds first so they don't get in the way.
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
  perform release_expired_holds(v_court.id, null);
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

-- cancel_booking: unpaid holds can always be dropped; paid bookings are refunded in full.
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
    if v_row.status = 'confirmed'
       and v_row.starts_at - make_interval(mins => v_club.cancel_cutoff_minutes) < now() then
      raise exception 'Too late to cancel (cutoff is % minutes before start)', v_club.cancel_cutoff_minutes;
    end if;
  end if;
  if v_row.status not in ('confirmed', 'pending_payment') then return v_row; end if;

  update bookings set
    status = 'cancelled',
    cancelled_at = now(),
    refund_status = case when paid_at is not null then 'requested' end
  where id = p_booking returning * into v_row;
  return v_row;
end;
$$;

-- Called by the stripe-webhook edge function when Checkout payment succeeds.
-- Returns 'confirmed', or 'refund' when the money must go back (the hold lapsed and
-- someone else took the slot, the booking was cancelled meanwhile, or it was already
-- paid through another Checkout session).
create or replace function public.mark_booking_paid(
  p_booking uuid, p_session text, p_payment_intent text, p_amount int
) returns text language plpgsql security definer set search_path = public as $$
declare v_row bookings;
begin
  select * into v_row from bookings where id = p_booking for update;
  if not found then return 'refund'; end if;
  if v_row.stripe_checkout_session_id = p_session and v_row.paid_at is not null then
    return 'confirmed'; -- webhook retried
  end if;
  if v_row.paid_at is not null or v_row.status = 'cancelled' or p_amount < v_row.price_cents then
    return 'refund';
  end if;
  begin
    update bookings set status = 'confirmed', paid_at = now(), hold_expires_at = null,
      stripe_checkout_session_id = p_session, stripe_payment_intent_id = p_payment_intent
    where id = p_booking;
  exception when exclusion_violation then
    -- The hold lapsed and the slot was rebooked before payment arrived.
    update bookings set status = 'cancelled', cancelled_at = now()
    where id = p_booking;
    return 'refund';
  end;
  return 'confirmed';
end;
$$;

-- Called by the stripe-webhook edge function when a Checkout session expires unpaid.
create or replace function public.expire_booking_hold(p_booking uuid, p_session text)
returns void language sql security definer set search_path = public as $$
  update bookings set status = 'expired'
  where id = p_booking and status = 'pending_payment'
    and (stripe_checkout_session_id is null or stripe_checkout_session_id = p_session);
$$;

-- Called by the payments edge function after Stripe accepts a refund (or fails to).
create or replace function public.mark_booking_refunded(p_booking uuid, p_ok boolean)
returns void language sql security definer set search_path = public as $$
  update bookings
  set refund_status = case when p_ok then 'refunded' else 'failed' end,
      refunded_at = case when p_ok then now() end
  where id = p_booking and refund_status = 'requested';
$$;

revoke execute on function public.mark_booking_paid(uuid, text, text, int) from public, anon, authenticated;
revoke execute on function public.expire_booking_hold(uuid, text) from public, anon, authenticated;
revoke execute on function public.mark_booking_refunded(uuid, boolean) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.mark_booking_paid(uuid, text, text, int) to service_role;
    grant execute on function public.expire_booking_hold(uuid, text) to service_role;
    grant execute on function public.mark_booking_refunded(uuid, boolean) to service_role;
    grant execute on function public.release_expired_holds(uuid, uuid) to service_role;
  end if;
end $$;
