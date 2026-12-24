-- Set up a whole club in one go: name, currency, courts with prices, peak hours and
-- the tier new members join on. Everything is created in one transaction, so a mistake
-- anywhere leaves no half-made club behind.

-- The tier members get when they join (admins can still choose on approval).
alter table public.clubs
  add column default_tier public.member_tier not null default 'peak';

-- join_club: as before, but new members get the club's default tier.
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

  insert into club_members (club_id, user_id, role, status, tier)
  values (v_club.id, auth.uid(), 'member',
          case when v_club.require_approval then 'pending'::member_status else 'active'::member_status end,
          v_club.default_tier)
  returning * into v_row;
  return v_row;
end;
$$;

-- p_courts:       [{"name": "Court 1", "surface": "Hard", "price_cents": 1200}, ...]  (at least one)
-- p_peak_periods: [{"days": [1,2,3,4,5], "start_time": "17:00", "end_time": "21:00"}, ...]
create or replace function public.create_club_with_setup(
  p_name text,
  p_timezone text,
  p_currency text,
  p_courts jsonb,
  p_peak_periods jsonb default '[]'::jsonb,
  p_default_tier public.member_tier default 'peak',
  p_require_approval boolean default true
) returns public.clubs language plpgsql security definer set search_path = public as $$
declare
  v_club clubs;
  v_court jsonb;
  v_peak jsonb;
  v_i int := 0;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if jsonb_typeof(p_courts) <> 'array' or jsonb_array_length(p_courts) = 0 then
    raise exception 'Add at least one court';
  end if;
  if jsonb_array_length(p_courts) > 50 then raise exception 'A club can have at most 50 courts'; end if;
  if jsonb_typeof(coalesce(p_peak_periods, '[]'::jsonb)) <> 'array' then raise exception 'Peak hours must be a list'; end if;

  -- create_club() checks the name and time zone and makes the caller the first admin.
  v_club := create_club(p_name, p_timezone);
  update clubs set
    currency = lower(coalesce(nullif(trim(p_currency), ''), 'gbp')),
    default_tier = coalesce(p_default_tier, 'peak'),
    require_approval = coalesce(p_require_approval, true)
  where id = v_club.id
  returning * into v_club;

  for v_court in select * from jsonb_array_elements(p_courts) loop
    v_i := v_i + 1;
    insert into courts (club_id, name, surface, price_cents, sort_order)
    values (v_club.id, trim(v_court ->> 'name'), coalesce(trim(v_court ->> 'surface'), ''),
            coalesce((v_court ->> 'price_cents')::int, 0), v_i);
  end loop;

  for v_peak in select * from jsonb_array_elements(coalesce(p_peak_periods, '[]'::jsonb)) loop
    insert into club_peak_periods (club_id, days, start_time, end_time)
    values (v_club.id,
            array(select jsonb_array_elements_text(v_peak -> 'days')::smallint),
            (v_peak ->> 'start_time')::time,
            (v_peak ->> 'end_time')::time);
  end loop;

  return v_club;
end;
$$;

revoke execute on function public.create_club_with_setup(text, text, text, jsonb, jsonb, public.member_tier, boolean) from public, anon;
grant execute on function public.create_club_with_setup(text, text, text, jsonb, jsonb, public.member_tier, boolean) to authenticated;
