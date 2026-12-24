-- New booking states for paid courts. Kept in their own migration because Postgres
-- cannot use a new enum value in the same transaction that adds it.
--   pending_payment: slot held while the member pays; it lapses at hold_expires_at
--   expired:         the hold lapsed (or Checkout expired) without payment
alter type public.booking_status add value if not exists 'pending_payment';
alter type public.booking_status add value if not exists 'expired';
