import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Chip, colors, headerRightStyle, Loading, Muted, styles as ui } from '../../../components/ui';
import { useAuth } from '../../../lib/auth';
import { choose, confirm, notify } from '../../../lib/dialogs';
import { formatPrice } from '../../../lib/money';
import { issueRefund, payForBooking, refreshAfterPayment } from '../../../lib/payments';
import { syncReminders } from '../../../lib/reminders';
import { errorMessage, supabase } from '../../../lib/supabase';
import { addDays, dayLabel, dayRange, describePeakPeriod, generateSlots, overlaps, timeInZone, ymdInZone, type PeakPeriod, type Slot } from '../../../lib/time';
import type { Booking, Club, Court, MemberTier, Role } from '../../../lib/types';

const CELL_W = 112;
const TIME_W = 62;

export default function Schedule() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useAuth();
  const me = session!.user.id;
  const [club, setClub] = useState<Club | null>(null);
  const [role, setRole] = useState<Role>('member');
  const [tier, setTier] = useState<MemberTier>('peak');
  const [peakPeriods, setPeakPeriods] = useState<PeakPeriod[]>([]);
  const [courts, setCourts] = useState<Court[]>([]);
  const [day, setDay] = useState<string | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const loadClub = useCallback(async () => {
    const [c, m, ct, pk] = await Promise.all([
      supabase.from('clubs').select('*').eq('id', id).single(),
      supabase.from('club_members').select('role, tier').eq('club_id', id).eq('user_id', me).single(),
      supabase.from('courts').select('*').eq('club_id', id).eq('is_active', true).order('sort_order').order('name'),
      supabase.from('club_peak_periods').select('days, start_time, end_time').eq('club_id', id).order('created_at'),
    ]);
    if (c.error) return notify('Could not load club', errorMessage(c.error));
    setClub(c.data as Club);
    setRole((m.data?.role as Role) ?? 'member');
    setTier((m.data?.tier as MemberTier) ?? 'peak');
    setPeakPeriods((pk.data as PeakPeriod[]) ?? []);
    setCourts((ct.data as Court[]) ?? []);
    setDay((d) => d ?? ymdInZone(new Date(), (c.data as Club).timezone));
  }, [id, me]);

  const fetchBookings = useCallback(async (): Promise<Booking[] | null> => {
    if (!club || !day) return null;
    const { from, to } = dayRange(day, club.timezone);
    const { data, error } = await supabase
      .from('bookings')
      .select('*, profiles(full_name)')
      .eq('club_id', club.id)
      .in('status', ['confirmed', 'pending_payment'])
      .lt('starts_at', to.toISOString())
      .gt('ends_at', from.toISOString());
    if (error) {
      notify('Could not load bookings', errorMessage(error));
      return null;
    }
    return (data as Booking[]) ?? [];
  }, [club, day]);

  const showBookings = useCallback((rows: Booking[] | null) => {
    if (!rows) return;
    setBookings(rows);
    setNow(new Date());
  }, []);

  const loadBookings = useCallback(() => fetchBookings().then(showBookings), [fetchBookings, showBookings]);

  useFocusEffect(useCallback(() => { loadClub(); }, [loadClub]));
  useEffect(() => {
    // Ignore a slow response for a day the member has already moved away from.
    let current = true;
    fetchBookings().then((rows) => { if (current) showBookings(rows); });
    return () => { current = false; };
  }, [fetchBookings, showBookings]);

  // Live updates: refresh when anyone in the club books or cancels.
  useEffect(() => {
    if (!club) return;
    const channel = supabase
      .channel(`bookings:${club.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings', filter: `club_id=eq.${club.id}` }, () => loadBookings())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [club, loadBookings]);

  const days = useMemo(() => {
    if (!club) return [];
    const today = ymdInZone(new Date(), club.timezone);
    return Array.from({ length: club.max_advance_days + 1 }, (_, i) => addDays(today, i));
  }, [club]);

  const slots = useMemo(() => (club && day ? generateSlots(day, club, peakPeriods) : []), [club, day, peakPeriods]);

  if (!club || !day) return <Loading />;
  const isAdmin = role === 'admin';
  // Off-peak members can't book peak slots (enforced by book_court; shown here).
  const lockedForMe = (slot: Slot) => tier === 'off_peak' && slot.peak;
  const peakSummary = peakPeriods.map(describePeakPeriod).join('; ');

  function bookingAt(court: Court, slot: Slot) {
    return bookings.find((b) => b.court_id === court.id
      && !(b.status === 'pending_payment' && b.hold_expires_at && new Date(b.hold_expires_at) <= now) // lapsed hold
      && overlaps(new Date(b.starts_at), new Date(b.ends_at), slot.start, slot.end));
  }

  function describe(court: Court, slot: Slot) {
    return `${court.name}, ${dayLabel(day!)} ${slot.label}–${timeInZone(slot.end, club!.timezone)}`;
  }

  const price = (court: Court) => formatPrice(court.price_cents, club!.currency);

  async function run<T>(p: PromiseLike<{ error: unknown; data: T }>, failTitle: string) {
    const { error } = await p;
    if (error) notify(failTitle, errorMessage(error));
    await loadBookings();
    return !error;
  }

  async function pay(bookingId: string) {
    try {
      await payForBooking(bookingId);
    } catch (e) {
      notify('Could not open payment', `${errorMessage(e)}\n\nYour slot is held for 35 minutes. You can pay from My bookings.`);
    }
    await refreshAfterPayment(loadBookings);
    syncReminders(me, { prompt: true });
  }

  async function book(court: Court, slot: Slot, alreadyConfirmed: boolean) {
    const priced = court.price_cents > 0;
    if (!alreadyConfirmed) {
      const ok = priced
        ? await confirm(`Book for ${price(court)}?`, `${describe(court, slot)}\n\nYou’ll pay by card next. The slot is held for you for 35 minutes.`, 'Book and pay')
        : await confirm('Book this court?', describe(court, slot), 'Book');
      if (!ok) return;
    }
    const { data, error } = await supabase.rpc('book_court', { p_court: court.id, p_starts_at: slot.start.toISOString() });
    await loadBookings();
    if (error) return notify('Could not book', errorMessage(error));
    if ((data as Booking).status === 'pending_payment') await pay((data as Booking).id);
    // Asks for notification permission the first time someone books on a phone.
    else syncReminders(me, { prompt: true });
  }

  async function cancel(b: Booking, title: string, court: Court, slot: Slot) {
    const refund = b.paid_at && b.currency ? `\n\nThe ${formatPrice(b.price_cents, b.currency)} paid will be refunded in full.` : '';
    const what = b.kind === 'block' ? 'block' : b.status === 'pending_payment' ? 'unpaid booking' : 'booking';
    if (!(await confirm(title, `${describe(court, slot)}\n\nCancel this ${what}?${refund}`, 'Cancel booking', true))) return;
    const { data, error } = await supabase.rpc('cancel_booking', { p_booking: b.id });
    if (error) notify('Could not cancel', errorMessage(error));
    else {
      if ((data as Booking).refund_status === 'requested') issueRefund(b.id);
      syncReminders(me);
    }
    await loadBookings();
  }

  async function onCell(court: Court, slot: Slot) {
    const b = bookingAt(court, slot);
    const past = slot.end <= now;
    if (!b) {
      if (past || slot.start < now) return;
      if (lockedForMe(slot)) {
        return notify('Peak time', `This slot is in peak hours (${peakSummary}), which are for peak members. Ask a club admin about changing your membership.`);
      }
      if (isAdmin) {
        const bookLabel = court.price_cents > 0 ? `Book for me (${price(court)})` : 'Book for me';
        const pick = await choose('Free slot', describe(court, slot), [bookLabel, 'Block this slot']);
        if (pick === 0) await book(court, slot, true);
        if (pick === 1) await run(supabase.rpc('block_court', {
          p_court: court.id, p_starts_at: slot.start.toISOString(), p_ends_at: slot.end.toISOString(), p_note: 'Unavailable',
        }), 'Could not block');
        return;
      }
      return book(court, slot, false);
    }
    const mine = b.user_id === me && b.kind === 'member';
    if (mine && b.status === 'pending_payment') {
      const pick = await choose('Awaiting payment', `${describe(court, slot)}\n\nPay ${formatPrice(b.price_cents, b.currency ?? club!.currency)} to confirm this booking.`, ['Pay now', 'Cancel booking']);
      if (pick === 0) await pay(b.id);
      if (pick === 1) await cancel(b, 'Your unpaid booking', court, slot);
      return;
    }
    const who = b.kind === 'block' ? `Blocked: ${b.note || 'unavailable'}`
      : mine ? 'Your booking'
      : `${b.status === 'pending_payment' ? 'Held for' : 'Booked by'} ${b.profiles?.full_name || 'a member'}`;
    if (past) return notify(who, describe(court, slot));
    if (mine || isAdmin) return cancel(b, who, court, slot);
    notify(who, describe(court, slot));
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Stack.Screen
        options={{
          title: club.name,
          headerRight: () => (
            <View style={headerRightStyle}>
              <Pressable hitSlop={8} onPress={() => router.push({ pathname: '/club/[id]/my-bookings', params: { id: club.id } })}>
                <Text style={s.headerLink}>Mine</Text>
              </Pressable>
              {isAdmin && (
                <Pressable hitSlop={8} onPress={() => router.push({ pathname: '/club/[id]/admin', params: { id: club.id } })}>
                  <Text style={s.headerLink}>Manage</Text>
                </Pressable>
              )}
            </View>
          ),
        }}
      />
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: 12, paddingBottom: 4 }}>
          {days.map((d, i) => (
            <Chip key={d} label={i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : dayLabel(d)} selected={d === day} onPress={() => setDay(d)} />
          ))}
        </ScrollView>
        <View style={s.legend}>
          <Legend color={colors.card} label="Free" border />
          <Legend color={colors.mine} label="Yours" />
          <Legend color={colors.taken} label="Booked" />
          <Legend color={colors.blocked} label="Blocked" />
          {courts.some((c) => c.price_cents > 0) && <Legend color={colors.unpaid} label="Unpaid" />}
        </View>
      </View>

      {courts.length === 0 ? (
        <View style={ui.center}>
          <Muted>{isAdmin ? 'Add your courts in Manage to start taking bookings.' : 'This club has no courts set up yet.'}</Muted>
        </View>
      ) : (
        <ScrollView
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await loadBookings(); setRefreshing(false); }} />}
          contentContainerStyle={{ paddingBottom: 40 }}
        >
          <ScrollView horizontal contentContainerStyle={{ paddingHorizontal: 12, flexGrow: 1, justifyContent: 'center' }}>
            <View>
              <View style={s.row}>
                <View style={{ width: TIME_W }} />
                {courts.map((c) => (
                  <View key={c.id} style={[s.courtHead, { width: CELL_W }]}>
                    <Text style={s.courtName} numberOfLines={1}>{c.name}</Text>
                    {!!c.surface && <Text style={s.courtSurface} numberOfLines={1}>{c.surface}</Text>}
                  </View>
                ))}
              </View>
              {slots.map((slot) => (
                <View key={slot.label} style={s.row}>
                  <View style={{ width: TIME_W }}>
                    <Text style={s.time}>{slot.label}</Text>
                    {slot.peak && <Text style={s.peakTag}>Peak</Text>}
                  </View>
                  {courts.map((court) => {
                    const b = bookingAt(court, slot);
                    const past = slot.start < now;
                    const mine = b?.user_id === me && b.kind === 'member';
                    const unpaid = mine && b?.status === 'pending_payment';
                    const bg = !b ? colors.card : b.kind === 'block' ? colors.blocked : unpaid ? colors.unpaid : mine ? colors.mine : colors.taken;
                    const locked = !b && !past && lockedForMe(slot);
                    const text = !b ? (past ? '' : locked ? 'Peak only' : court.price_cents > 0 ? price(court) : 'Book')
                      : b.kind === 'block' ? (b.note || 'Blocked') : unpaid ? 'Pay' : mine ? 'You' : (b.profiles?.full_name || 'Booked');
                    return (
                      <Pressable
                        key={court.id}
                        onPress={() => onCell(court, slot)}
                        accessibilityLabel={`${court.name} ${slot.label}: ${b ? text : past ? 'past' : locked ? 'peak only' : 'free'}`}
                        style={({ pressed }) => [
                          s.cell, { width: CELL_W - 6, backgroundColor: locked ? colors.bg : bg },
                          !b && !past && !locked && s.cellFree, locked && s.cellLocked, past && { opacity: 0.45 }, pressed && { opacity: 0.7 },
                        ]}
                      >
                        <Text numberOfLines={1} style={[s.cellText, mine && !unpaid && { color: '#fff' }, !b && { color: locked ? colors.muted : colors.primary }]}>{text}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>
          </ScrollView>
          <View style={{ padding: 16, alignItems: 'center' }}>
            <Muted>
              {club.slot_minutes}-minute slots · up to {club.max_active_bookings} upcoming booking{club.max_active_bookings === 1 ? '' : 's'} · cancel at least {club.cancel_cutoff_minutes} min before
            </Muted>
            {peakPeriods.length > 0 && (
              <Muted>
                Peak hours: {peakSummary}.{tier === 'off_peak' ? ' As an off-peak member you can book any time outside these.' : ''}
              </Muted>
            )}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

function Legend({ color, label, border }: { color: string; label: string; border?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginRight: 14 }}>
      <View style={{ width: 14, height: 14, borderRadius: 4, backgroundColor: color, marginRight: 5, borderWidth: border ? 1 : 0, borderColor: colors.primary }} />
      <Text style={{ fontSize: 12, color: colors.muted }}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  headerLink: { color: '#fff', fontSize: 16, fontWeight: '600' },
  legend: { flexDirection: 'row', paddingHorizontal: 14, paddingBottom: 10, flexWrap: 'wrap' },
  row: { flexDirection: 'row', alignItems: 'center' },
  courtHead: { paddingVertical: 8, alignItems: 'center' },
  courtName: { fontWeight: '700', color: colors.text, fontSize: 14 },
  courtSurface: { fontSize: 11, color: colors.muted },
  time: { fontSize: 13, color: colors.muted, fontVariant: ['tabular-nums'] },
  peakTag: { fontSize: 10, fontWeight: '700', color: colors.peak, textTransform: 'uppercase', letterSpacing: 0.5 },
  cellLocked: { borderWidth: 1, borderColor: colors.border, borderStyle: 'dashed' },
  cell: {
    height: 44, margin: 3, borderRadius: 8, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4,
  },
  cellFree: { borderWidth: 1, borderColor: colors.primarySoft },
  cellText: { fontSize: 13, fontWeight: '600', color: colors.text },
});
