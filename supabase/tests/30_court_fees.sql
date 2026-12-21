-- Behavioural tests for court fees: payment holds, Stripe confirmations and refunds.
-- Runs after 20_booking_rules.sql (reuses its test.* helpers) with a club of its own.
\set ON_ERROR_STOP on
reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000f1', 'fee-admin@example.com', '{"full_name":"Fay Admin"}'),
  ('00000000-0000-0000-0000-0000000000f2', 'dan@example.com', '{"full_name":"Dan Payer"}'),
  ('00000000-0000-0000-0000-0000000000f3', 'eve@example.com', '{"full_name":"Eve Payer"}');

create temp table fx (k text primary key, v text);
grant all on fx to authenticated;

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', false);
insert into fx select 'club', (create_club('Hilltop Padel', 'Europe/London')).id;
insert into fx select 'code', join_code from clubs where id = (select v::uuid from fx where k = 'club');
insert into courts (club_id, name, price_cents) select v::uuid, 'Paid court', 1200 from fx where k = 'club';
insert into courts (club_id, name) select v::uuid, 'Free court' from fx where k = 'club';
insert into fx select 'paid', id from courts where name = 'Paid court';
insert into fx select 'free', id from courts where name = 'Free court';
insert into fx select 's' || n, ((((now() at time zone 'Europe/London')::date + 1) + time '09:00') at time zone 'Europe/London') + make_interval(hours => n)
  from generate_series(1, 6) n; -- s1 = 10:00 tomorrow ... s6 = 15:00
update clubs set require_approval = false, max_active_bookings = 3 where id = (select v::uuid from fx where k = 'club');
select test.ok((select currency from clubs where id = (select v::uuid from fx where k = 'club')) = 'gbp', 'clubs default to GBP');

-- Admins cannot connect Stripe accounts or enable payments directly
select test.expect_error(format('insert into club_payment_accounts (club_id, stripe_account_id, charges_enabled) values (%L, ''acct_evil'', true)', (select v from fx where k='club')), 'row-level security');
select test.expect_error(format('select mark_booking_paid(gen_random_uuid(), ''cs'', ''pi'', 1)'), 'permission denied');
select test.expect_error(format('select mark_booking_refunded(gen_random_uuid(), true)'), 'permission denied');

-- Members join
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', false);
select join_club((select v from fx where k = 'code'));
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f3', false);
select join_club((select v from fx where k = 'code'));

-- Priced courts can't be booked until the club's Stripe account can take payments
select test.expect_error(format('select book_court(%L, %L)', (select v from fx where k='paid'), (select v from fx where k='s1')), 'not set up to take payments');
reset role;
insert into club_payment_accounts (club_id, stripe_account_id, charges_enabled) select v::uuid, 'acct_test', true from fx where k = 'club';
set role authenticated;

-- Free courts are unaffected
insert into fx select 'eve_free', (book_court((select v::uuid from fx where k='free'), (select v::timestamptz from fx where k='s1'))).id;
select test.ok((select status = 'confirmed' and price_cents = 0 and hold_expires_at is null from bookings where id = (select v::uuid from fx where k='eve_free')), 'free court confirms immediately');

-- Booking a priced court holds the slot pending payment
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', false);
insert into fx select 'dan1', (book_court((select v::uuid from fx where k='paid'), (select v::timestamptz from fx where k='s1'))).id;
select test.ok((select status = 'pending_payment' and price_cents = 1200 and currency = 'gbp'
                  and hold_expires_at between now() + interval '34 minutes' and now() + interval '36 minutes'
                from bookings where id = (select v::uuid from fx where k='dan1')), 'priced booking is held for payment');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f3', false);
select test.expect_error(format('select book_court(%L, %L)', (select v from fx where k='paid'), (select v from fx where k='s1')), 'just been taken');

-- A lapsed hold frees the slot for someone else
reset role;
update bookings set hold_expires_at = now() - interval '1 minute' where id = (select v::uuid from fx where k='dan1');
set role authenticated;
insert into fx select 'eve1', (book_court((select v::uuid from fx where k='paid'), (select v::timestamptz from fx where k='s1'))).id;
select test.ok((select status from bookings where id = (select v::uuid from fx where k='dan1')) = 'expired', 'lapsed hold is released');

-- Stripe confirmations (as the webhook, i.e. service role)
reset role;
select test.ok(mark_booking_paid((select v::uuid from fx where k='dan1'), 'cs_dan1', 'pi_dan1', 1200) = 'refund', 'late payment for a retaken slot is refunded');
select test.ok((select status from bookings where id = (select v::uuid from fx where k='dan1')) = 'cancelled', 'late-paid booking ends cancelled');
select test.ok(mark_booking_paid((select v::uuid from fx where k='eve1'), 'cs_eve1', 'pi_eve1', 1200) = 'confirmed', 'payment confirms the booking');
select test.ok((select status = 'confirmed' and paid_at is not null and hold_expires_at is null and stripe_payment_intent_id = 'pi_eve1'
                from bookings where id = (select v::uuid from fx where k='eve1')), 'payment details recorded');
select test.ok(mark_booking_paid((select v::uuid from fx where k='eve1'), 'cs_eve1', 'pi_eve1', 1200) = 'confirmed', 'webhook retries are harmless');
select test.ok(mark_booking_paid((select v::uuid from fx where k='eve1'), 'cs_eve1_again', 'pi_eve1_again', 1200) = 'refund', 'a second payment for the same booking is refunded');
select test.ok(mark_booking_paid(gen_random_uuid(), 'cs_x', 'pi_x', 1200) = 'refund', 'payment for an unknown booking is refunded');

-- A lapsed hold whose slot is still free is honoured when payment arrives
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', false);
insert into fx select 'dan2', (book_court((select v::uuid from fx where k='paid'), (select v::timestamptz from fx where k='s2'))).id;
reset role;
update bookings set status = 'expired', hold_expires_at = now() - interval '1 minute' where id = (select v::uuid from fx where k='dan2');
select test.ok(mark_booking_paid((select v::uuid from fx where k='dan2'), 'cs_dan2', 'pi_dan2', 1200) = 'confirmed', 'late payment for a still-free slot is honoured');

-- Underpayment is refunded rather than confirmed
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', false);
insert into fx select 'dan3', (book_court((select v::uuid from fx where k='paid'), (select v::timestamptz from fx where k='s3'))).id;
reset role;
select test.ok(mark_booking_paid((select v::uuid from fx where k='dan3'), 'cs_dan3', 'pi_dan3', 100) = 'refund', 'underpayment is refunded');

-- Unpaid holds count towards the booking limit (Dan: dan2 confirmed + dan3 held + 1 more = 3)
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', false);
insert into fx select 'dan4', (book_court((select v::uuid from fx where k='paid'), (select v::timestamptz from fx where k='s4'))).id;
select test.expect_error(format('select book_court(%L, %L)', (select v from fx where k='free'), (select v from fx where k='s5')), 'club limit');

-- Checkout expiry releases the hold, but only for the session the booking is on
reset role;
update bookings set stripe_checkout_session_id = 'cs_dan4' where id = (select v::uuid from fx where k='dan4');
select expire_booking_hold((select v::uuid from fx where k='dan4'), 'cs_old');
select test.ok((select status from bookings where id = (select v::uuid from fx where k='dan4')) = 'pending_payment', 'expiry of an older session is ignored');
select expire_booking_hold((select v::uuid from fx where k='dan4'), 'cs_dan4');
select test.ok((select status from bookings where id = (select v::uuid from fx where k='dan4')) = 'expired', 'checkout expiry releases the hold');

-- Cancelling an unpaid hold needs no refund; cancelling a paid booking requests one
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', false);
select cancel_booking((select v::uuid from fx where k='dan3'));
select test.ok((select status = 'cancelled' and refund_status is null from bookings where id = (select v::uuid from fx where k='dan3')), 'cancelled hold: no refund');
select cancel_booking((select v::uuid from fx where k='dan2'));
select test.ok((select status = 'cancelled' and refund_status = 'requested' from bookings where id = (select v::uuid from fx where k='dan2')), 'cancelled paid booking: refund requested');
reset role;
select mark_booking_refunded((select v::uuid from fx where k='dan2'), true);
select mark_booking_refunded((select v::uuid from fx where k='dan2'), false); -- late failure report is ignored
select test.ok((select refund_status = 'refunded' and refunded_at is not null from bookings where id = (select v::uuid from fx where k='dan2')), 'refund recorded once');

-- Admin cancelling a member's paid booking also refunds it
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', false);
select cancel_booking((select v::uuid from fx where k='eve1'));
select test.ok((select refund_status = 'requested' from bookings where id = (select v::uuid from fx where k='eve1')), 'admin cancellation requests refund');
-- Members can see payment readiness, but not change it
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f3', false);
select test.ok((select charges_enabled from club_payment_accounts) = true, 'members can see the club takes payments');
update club_payment_accounts set charges_enabled = false;
reset role;
select test.ok((select charges_enabled from club_payment_accounts where stripe_account_id = 'acct_test'), 'members cannot disable payments');

\echo 'ALL COURT FEE TESTS PASSED'
