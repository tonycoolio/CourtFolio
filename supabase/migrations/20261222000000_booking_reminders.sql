-- Booking reminders: each member chooses how long before a booking to be reminded.
-- Stored on the profile so the choice follows them across devices. 0 = off.
alter table public.profiles
  add column reminder_minutes int not null default 60
  check (reminder_minutes in (0, 15, 30, 60, 120, 1440));
