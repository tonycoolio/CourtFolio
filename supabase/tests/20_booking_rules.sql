-- Behavioural tests for the booking rules and row level security.
\set ON_ERROR_STOP on
create schema test;
create function test.expect_error(p_sql text, p_pattern text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL: expected error matching "%" from: %', p_pattern, p_sql;
exception when others then
  if sqlerrm like 'FAIL:%' then raise; end if;
  if sqlerrm !~* p_pattern then
    raise exception 'FAIL: expected "%" but got "%" from: %', p_pattern, sqlerrm, p_sql;
  end if;
end $$;
create function test.ok(p_cond boolean, p_msg text) returns void language plpgsql as $$
begin
  if not coalesce(p_cond, false) then raise exception 'FAIL: %', p_msg; end if;
end $$;
grant usage on schema test to authenticated, anon;
grant execute on all functions in schema test to authenticated, anon;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000000a', 'admin@example.com', '{"full_name":"Ada Admin"}'),
  ('00000000-0000-0000-0000-00000000000b', 'bob@example.com',   '{"full_name":"Bob Member"}'),
  ('00000000-0000-0000-0000-00000000000c', 'cat@example.com',   '{"full_name":"Cat Member"}'),
  ('00000000-0000-0000-0000-00000000000d', 'out@example.com',   '{"full_name":"Olly Outsider"}');
select test.ok((select count(*) from profiles) = 4, 'profiles created by signup trigger');

create temp table ctx (k text primary key, v text);
grant all on ctx to authenticated;

-- Admin creates the club and two courts --------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into ctx select 'club', (create_club('Riverside Tennis', 'Europe/London')).id;
insert into ctx select 'code', join_code from clubs;
insert into courts (club_id, name, sort_order) select v::uuid, 'Court 1', 1 from ctx where k = 'club';
insert into courts (club_id, name, sort_order) select v::uuid, 'Court 2', 2 from ctx where k = 'club';
insert into ctx select 'c1', id from courts where name = 'Court 1';
insert into ctx select 'c2', id from courts where name = 'Court 2';
-- tomorrow 10:00 club time, as timestamptz
insert into ctx select 't10', (((now() at time zone 'Europe/London')::date + 1) + time '10:00') at time zone 'Europe/London';
select test.expect_error($$select create_club('X', 'Mars/Olympus')$$, 'Unknown time zone');

-- Bob joins with the code -> pending until approved ---------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select test.ok((join_club((select lower(v) from ctx where k = 'code'))).status = 'pending', 'join is pending (code case-insensitive)');
select test.ok((select count(*) from courts) = 0, 'pending member cannot see courts');
select test.ok((select count(*) from clubs) = 1, 'pending member can see club name');
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c1'), (select v from ctx where k='t10')), 'active member');
update club_members set status = 'active', role = 'admin' where user_id = auth.uid();
select test.ok((select status from club_members where user_id = auth.uid()) = 'pending', 'member cannot self-approve');

-- Admin approves Bob; Cat joins and is approved ------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
select join_club((select v from ctx where k = 'code'));
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
update club_members set status = 'active' where role = 'member';
select test.ok((select count(*) from club_members where status = 'active') = 3, 'admin approved members');

-- Booking rules ---------------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select test.ok((select count(*) from courts) = 2, 'active member sees courts');
select book_court((select v::uuid from ctx where k='c1'), (select v::timestamptz from ctx where k='t10'));
select test.ok((select ends_at - starts_at from bookings) = interval '60 minutes', 'slot length from club rules');
select test.expect_error(format('insert into bookings (club_id, court_id, user_id, starts_at, ends_at) values (%L, %L, auth.uid(), now() + interval ''2 day'', now() + interval ''2 day 1 hour'')',
  (select v from ctx where k='club'), (select v from ctx where k='c1')), 'row-level security');
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c1'), (select v::timestamptz + interval '30 min' from ctx where k='t10')), 'slot boundary');
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c1'), (select v::timestamptz - interval '5 hours' from ctx where k='t10')), 'opening hours');
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c1'), (select v::timestamptz + interval '12 hours' from ctx where k='t10')), 'opening hours');
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c1'), (select v::timestamptz - interval '2 days' from ctx where k='t10')), 'already passed');
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c1'), (select v::timestamptz + interval '8 days' from ctx where k='t10')), 'in advance');

-- Cat cannot take Bob's slot, but can take Court 2 at the same time
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c1'), (select v from ctx where k='t10')), 'just been taken');
select book_court((select v::uuid from ctx where k='c2'), (select v::timestamptz from ctx where k='t10'));
select test.ok((select count(*) from bookings) = 2, 'members see the whole club schedule');
select test.ok((select count(*) from profiles) = 3, 'members see names of fellow club members only');
select test.expect_error(format('select cancel_booking(%L)', (select id from bookings where user_id = '00000000-0000-0000-0000-00000000000b')), 'your own');

-- Limit: Bob has 1, club limit is 2
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select book_court((select v::uuid from ctx where k='c1'), (select v::timestamptz + interval '1 hour' from ctx where k='t10'));
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c1'), (select v::timestamptz + interval '2 hours' from ctx where k='t10')), 'club limit');
-- Cancelling frees a slot under the limit
select cancel_booking((select id from bookings where user_id = auth.uid() and starts_at = (select v::timestamptz from ctx where k='t10')));
select book_court((select v::uuid from ctx where k='c1'), (select v::timestamptz + interval '2 hours' from ctx where k='t10'));
select test.ok((select count(*) from bookings where status = 'confirmed' and user_id = auth.uid()) = 2, 'cancel then rebook within limit');
-- Cancelled slot can be rebooked by someone else
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
select book_court((select v::uuid from ctx where k='c1'), (select v::timestamptz from ctx where k='t10'));

-- Outsider sees nothing --------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000d', false);
select test.ok((select count(*) from bookings) = 0 and (select count(*) from clubs) = 0
               and (select count(*) from club_members) = 0, 'outsider sees no club data');
select test.expect_error(format('select block_court(%L, now() + interval ''1 day'', now() + interval ''1 day 2 hours'')', (select v from ctx where k='c1')), 'admins');

-- Admin tools ------------------------------------------------------------------
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select test.expect_error(format('select block_court(%L, %L, %L)', (select v from ctx where k='c2'), (select v from ctx where k='t10'), (select v::timestamptz + interval '3 hours' from ctx where k='t10')), 'overlaps');
select block_court((select v::uuid from ctx where k='c2'), (select v::timestamptz + interval '4 hours' from ctx where k='t10'), (select v::timestamptz + interval '6 hours' from ctx where k='t10'), 'Resurfacing');
select cancel_booking((select id from bookings where user_id = '00000000-0000-0000-0000-00000000000c' and court_id = (select v::uuid from ctx where k='c2')));
select test.ok(regenerate_join_code((select v::uuid from ctx where k='club')) <> (select v from ctx where k='code'), 'join code rotated');
select test.expect_error($$update club_members set role = 'member' where user_id = auth.uid()$$, 'at least one admin');
update clubs set slot_minutes = 30, max_active_bookings = 5, require_approval = false;

-- Members cannot change club rules
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
update clubs set max_active_bookings = 50;
select test.ok((select max_active_bookings from clubs) = 5, 'member cannot edit club rules');
-- 30-minute slots now allowed
select book_court((select v::uuid from ctx where k='c2'), (select v::timestamptz + interval '30 min' from ctx where k='t10'));
-- Blocked time cannot be booked
select test.expect_error(format('select book_court(%L, %L)', (select v from ctx where k='c2'), (select v::timestamptz + interval '4 hours 30 min' from ctx where k='t10')), 'just been taken');

-- Account deletion -------------------------------------------------------------
select delete_my_account();
reset role;
select test.ok(not exists (select 1 from auth.users where email = 'bob@example.com'), 'bob deleted');
select test.ok(not exists (select 1 from bookings where user_id = '00000000-0000-0000-0000-00000000000b'), 'bob bookings removed');
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select test.expect_error('select delete_my_account()', 'only admin');
reset role;

-- Booking reminder preference ---------------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
select test.ok((select reminder_minutes from profiles where id = auth.uid()) = 60, 'reminders default to 1 hour before');
update profiles set reminder_minutes = 1440 where id = auth.uid();
select test.ok((select reminder_minutes from profiles where id = auth.uid()) = 1440, 'member sets own reminder');
select test.expect_error($$update profiles set reminder_minutes = 7 where id = auth.uid()$$, 'check constraint');
update profiles set reminder_minutes = 0 where id = '00000000-0000-0000-0000-00000000000a';
reset role;
select test.ok((select reminder_minutes from profiles where id = '00000000-0000-0000-0000-00000000000a') = 60, 'cannot change someone else''s reminder');

\echo 'ALL DATABASE TESTS PASSED'
