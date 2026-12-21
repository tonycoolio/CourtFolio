export type Role = 'admin' | 'member';
export type MemberStatus = 'pending' | 'active' | 'suspended';
/** Peak members can book any slot; off-peak members only slots outside the club's peak hours. */
export type MemberTier = 'peak' | 'off_peak';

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
  currency: string;
  /** Tier given to members who join. */
  default_tier: MemberTier;
};

export type PaymentAccountStatus = {
  club_id: string;
  charges_enabled: boolean;
  details_submitted: boolean;
};

export type Membership = {
  club_id: string;
  user_id: string;
  role: Role;
  status: MemberStatus;
  tier: MemberTier;
  created_at: string;
};

export type Court = {
  id: string;
  club_id: string;
  name: string;
  surface: string;
  is_active: boolean;
  sort_order: number;
  /** Per booking slot, in minor units (pence/cents). 0 = free. */
  price_cents: number;
};

export type Booking = {
  id: string;
  club_id: string;
  court_id: string;
  user_id: string | null;
  kind: 'member' | 'block';
  status: 'confirmed' | 'cancelled' | 'pending_payment' | 'expired';
  starts_at: string;
  ends_at: string;
  note: string;
  price_cents: number;
  currency: string | null;
  hold_expires_at: string | null;
  paid_at: string | null;
  refund_status: 'requested' | 'refunded' | 'failed' | null;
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
