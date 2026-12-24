-- Behavioural tests for membership tiers and peak hours. Self-contained club.
\set ON_ERROR_STOP on
reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a1', 'tier-admin@example.com', '{"full_name":"Tia Admin"}'),
  ('00000000-0000-0000-0000-0000000000a2', 'pete@example.com', '{"full_name":"Pete Peak"}'),
  ('00000000-0000-0000-0000-0000000000a3', 'olive@example.com', '{"full_name":"Olive Offpeak"}');

create temp table tx (k text primary key, v text);
grant all on tx to authenticated;
-- The next Wednesday and Saturday 1–7 days from now (always within the booking window).
insert into tx select 'wed', (current_date + 1 + ((3 - extract(isodow from current_date + 1)::int + 7) % 7))::text;
insert into tx select 'sat', (current_date + 1 + ((6 - extract(isodow from current_date + 1)::int + 7) % 7))::text;
create function pg_temp.at(p_day text, p_time text) returns timestamptz language sql as $$
  select ((select v::date from tx where k = p_day) + p_time::time) at time zone 'Europe/London'
$$;
create function pg_temp.try_book(p_day text, p_time text) returns text language plpgsql as $$
begin
  perform book_court((select v::uuid from tx where k = 'court'), pg_temp.at(p_day, p_time));
  return 'booked';
exception when others then
  return sqlerrm;
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
insert into tx select 'club', (create_club('Tiered Tennis', 'Europe/London')).id;
insert into tx select 'code', join_code from clubs where id = (select v::uuid from tx where k = 'club');
update clubs set require_approval = false, max_active_bookings = 20 where id = (select v::uuid from tx where k = 'club');
insert into courts (club_id, name) select v::uuid, 'Court 1' from tx where k = 'club';
insert into tx select 'court', id from courts where club_id = (select v::uuid from tx where k = 'club');
select test.ok((select tier from club_members where user_id = auth.uid()) = 'peak', 'the founding admin is a peak member');

-- Admin sets peak hours: weekday evenings and weekend mornings
insert into club_peak_periods (club_id, days, start_time, end_time)
  select v::uuid, '{1,2,3,4,5}', '17:00', '21:00' from tx where k = 'club';
insert into club_peak_periods (club_id, days, start_time, end_time)
  select v::uuid, '{6,7}', '08:00', '13:00' from tx where k = 'club';
select test.expect_error(format('insert into club_peak_periods (club_id, days, start_time, end_time) values (%L, ''{8}'', ''10:00'', ''11:00'')', (select v from tx where k='club')), 'check constraint');
select test.expect_error(format('insert into club_peak_periods (club_id, days, start_time, end_time) values (%L, ''{1}'', ''11:00'', ''10:00'')', (select v from tx where k='club')), 'check constraint');

-- is_peak_slot
select test.ok(is_peak_slot((select v::uuid from tx where k='club'), pg_temp.at('wed', '18:00'), pg_temp.at('wed', '19:00')), 'weekday evening is peak');
select test.ok(is_peak_slot((select v::uuid from tx where k='club'), pg_temp.at('wed', '16:30'), pg_temp.at('wed', '17:30')), 'a slot running into peak hours is peak');
select test.ok(not is_peak_slot((select v::uuid from tx where k='club'), pg_temp.at('wed', '16:00'), pg_temp.at('wed', '17:00')), 'a slot ending as peak starts is off-peak');
select test.ok(not is_peak_slot((select v::uuid from tx where k='club'), pg_temp.at('wed', '21:00'), pg_temp.at('wed', '22:00')), 'a slot starting as peak ends is off-peak');
select test.ok(not is_peak_slot((select v::uuid from tx where k='club'), pg_temp.at('wed', '09:00'), pg_temp.at('wed', '10:00')), 'weekday morning is off-peak');
select test.ok(is_peak_slot((select v::uuid from tx where k='club'), pg_temp.at('sat', '09:00'), pg_temp.at('sat', '10:00')), 'weekend morning is peak');
select test.ok(not is_peak_slot((select v::uuid from tx where k='club'), pg_temp.at('sat', '18:00'), pg_temp.at('sat', '19:00')), 'weekend evening is off-peak');

-- Members join (as peak, the default); admin makes Olive off-peak
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select join_club((select v from tx where k = 'code'));
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);
select test.ok((join_club((select v from tx where k = 'code'))).tier = 'peak', 'new members start as peak');
-- Members can't change their own tier or the peak hours
update club_members set tier = 'off_peak' where user_id = '00000000-0000-0000-0000-0000000000a2';
delete from club_peak_periods;
select test.expect_error(format('insert into club_peak_periods (club_id, days, start_time, end_time) values (%L, ''{1}'', ''06:00'', ''07:00'')', (select v from tx where k='club')), 'row-level security');
select test.ok((select count(*) from club_peak_periods) = 2, 'members can see peak hours but not change them');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
select test.ok((select tier from club_members where user_id = '00000000-0000-0000-0000-0000000000a2') = 'peak', 'members cannot change other members'' tiers');
update club_members set tier = 'off_peak' where user_id = '00000000-0000-0000-0000-0000000000a3';

-- Off-peak members are kept out of peak slots, and only peak slots
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);
select test.ok(pg_temp.try_book('wed', '18:00') ~ 'Peak-time slots are for peak members', 'off-peak member refused a weekday evening');
select test.ok(pg_temp.try_book('sat', '12:00') ~ 'Peak-time slots are for peak members', 'off-peak member refused a weekend morning');
select test.ok(pg_temp.try_book('wed', '16:00') = 'booked', 'off-peak member books just before peak');
select test.ok(pg_temp.try_book('wed', '21:00') = 'booked', 'off-peak member books just after peak');
select test.ok(pg_temp.try_book('sat', '13:00') = 'booked', 'off-peak member books weekend afternoon');

-- Peak members book anything
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.ok(pg_temp.try_book('wed', '18:00') = 'booked', 'peak member books a peak slot');

-- Upgrading takes effect immediately
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
update club_members set tier = 'peak' where user_id = '00000000-0000-0000-0000-0000000000a3';
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);
select test.ok(pg_temp.try_book('wed', '19:00') = 'booked', 'upgraded member books a peak slot');

-- The rule applies to admins' own bookings too
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
update club_members set tier = 'off_peak' where user_id = auth.uid();
select test.ok(pg_temp.try_book('wed', '20:00') ~ 'Peak-time slots', 'off-peak admin is also kept out of peak slots');
update club_members set tier = 'peak' where user_id = auth.uid();

-- Removing peak hours opens everything to off-peak members
update club_members set tier = 'off_peak' where user_id = '00000000-0000-0000-0000-0000000000a3';
delete from club_peak_periods where club_id = (select v::uuid from tx where k = 'club');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', false);
select test.ok(pg_temp.try_book('sat', '09:00') = 'booked', 'with no peak hours, off-peak members book anything');

-- Admin handover: several admins allowed, at least one required
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
update club_members set role = 'admin' where user_id = '00000000-0000-0000-0000-0000000000a2';
update club_members set role = 'member' where user_id = auth.uid();
select test.ok((select role from club_members where user_id = '00000000-0000-0000-0000-0000000000a1') = 'member', 'admin hands over and steps down');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
select test.expect_error($$update club_members set role = 'member' where user_id = auth.uid()$$, 'at least one admin');
reset role;

\echo 'ALL MEMBERSHIP TIER TESTS PASSED'
