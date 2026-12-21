export type Role = 'admin' | 'member';
export type MemberStatus = 'pending' | 'active' | 'suspended';

export type Club = {
  id: string;
  name: string;
  timezone: string;
  join_code: string;
  open_time: string;
  close_time: string;
  slot_minutes: number;
  max_advance_days: number;
  max_active_bookings: number;
  cancel_cutoff_minutes: number;
  require_approval: boolean;
};

export type Membership = {
  club_id: string;
  user_id: string;
  role: Role;
  status: MemberStatus;
  created_at: string;
};

export type Court = {
  id: string;
  club_id: string;
  name: string;
  surface: string;
  is_active: boolean;
  sort_order: number;
};

export type Booking = {
  id: string;
  club_id: string;
  court_id: string;
  user_id: string | null;
  kind: 'member' | 'block';
  status: 'confirmed' | 'cancelled';
  starts_at: string;
  ends_at: string;
  note: string;
  profiles?: { full_name: string } | null;
};

export type Profile = { id: string; full_name: string; email: string | null };

/** A local notification to schedule on the phone. */
export type ScheduledReminder = {
  identifier: string;
  fireAt: Date;
  title: string;
  body: string;
  url: string;
};
