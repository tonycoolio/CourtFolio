-- Behavioural tests for setting up a club in one step.
\set ON_ERROR_STOP on
reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000b1', 'founder@example.com', '{"full_name":"Fran Founder"}'),
  ('00000000-0000-0000-0000-0000000000b2', 'joiner@example.com', '{"full_name":"Jo Joiner"}');
create temp table sx (k text primary key, v text);
grant all on sx to authenticated;

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', false);

-- Mistakes create nothing at all
select test.expect_error($$select create_club_with_setup('Nope', 'Europe/London', 'gbp', '[]')$$, 'at least one court');
select test.expect_error($$select create_club_with_setup('Nope', 'Europe/London', 'gbp', '[{"name": "Court 1", "price_cents": -5}]')$$, 'check constraint');
select test.expect_error($$select create_club_with_setup('Nope', 'Europe/London', 'gbp', '[{"name": "Court 1"}]', '[{"days": [1], "start_time": "21:00", "end_time": "17:00"}]')$$, 'check constraint');
select test.expect_error($$select create_club_with_setup('Nope', 'Europe/London', 'pounds', '[{"name": "Court 1"}]')$$, 'check constraint');
select test.expect_error($$select create_club_with_setup('Nope', 'Mars/Olympus', 'gbp', '[{"name": "Court 1"}]')$$, 'Unknown time zone');
select test.ok((select count(*) from club_members where user_id = auth.uid()) = 0, 'failed setups leave no club behind');

-- A full setup
insert into sx select 'club', (create_club_with_setup(
  'Lakeside Padel', 'Europe/London', 'EUR',
  '[{"name": "Court 1", "surface": "Glass", "price_cents": 1600}, {"name": "Court 2", "price_cents": 1600}, {"name": "Practice", "price_cents": 0}]',
  '[{"days": [1,2,3,4,5], "start_time": "17:00", "end_time": "21:00"}, {"days": [6,7], "start_time": "08:00", "end_time": "13:00"}]',
  'off_peak', false)).id;
select test.ok((select currency = 'eur' and default_tier = 'off_peak' and not require_approval from clubs where id = (select v::uuid from sx where k = 'club')), 'club settings saved');
select test.ok((select string_agg(name || ':' || price_cents || ':' || surface, ',' order by sort_order) from courts where club_id = (select v::uuid from sx where k = 'club'))
               = 'Court 1:1600:Glass,Court 2:1600:,Practice:0:', 'courts and prices created in order');
select test.ok((select count(*) from club_peak_periods where club_id = (select v::uuid from sx where k = 'club')) = 2, 'peak hours created');
select test.ok((select role = 'admin' and status = 'active' and tier = 'peak' from club_members where user_id = auth.uid()), 'founder is an active admin with full access');
insert into sx select 'code', join_code from clubs where id = (select v::uuid from sx where k = 'club');

-- New members join on the default tier
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b2', false);
select test.ok((join_club((select v from sx where k = 'code'))).tier = 'off_peak', 'new member joins on the club default tier');
select test.ok((select status from club_members where user_id = auth.uid()) = 'active', 'no approval needed when the club says so');
reset role;

-- Signed-out visitors can't create clubs
set role anon;
select test.expect_error($$select create_club_with_setup('Anon', 'UTC', 'gbp', '[{"name": "C"}]')$$, 'permission denied');
reset role;

\echo 'ALL CLUB SETUP TESTS PASSED'
