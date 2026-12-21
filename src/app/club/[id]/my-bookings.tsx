import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { Badge, Button, Card, colors, Loading, Muted, Screen, Title } from '../../../components/ui';
import { useAuth } from '../../../lib/auth';
import { confirm, notify } from '../../../lib/dialogs';
import { formatPrice } from '../../../lib/money';
import { issueRefund, payForBooking, refreshAfterPayment } from '../../../lib/payments';
import { syncReminders } from '../../../lib/reminders';
import { errorMessage, supabase } from '../../../lib/supabase';
import { dayLabel, timeInZone, ymdInZone } from '../../../lib/time';
import type { Booking, Club } from '../../../lib/types';

type Row = Booking & { courts: { name: string } };

export default function MyBookings() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useAuth();
  const me = session!.user.id;
  const [club, setClub] = useState<Club | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [c, b] = await Promise.all([
      supabase.from('clubs').select('*').eq('id', id).single(),
      supabase.from('bookings').select('*, courts(name)')
        .eq('club_id', id).eq('user_id', me).eq('kind', 'member').in('status', ['confirmed', 'pending_payment'])
        .gt('ends_at', new Date().toISOString()).order('starts_at'),
    ]);
    if (c.error || b.error) notify('Could not load bookings', errorMessage(c.error ?? b.error));
    const t = Date.now();
    setClub(c.data as Club);
    // Holds that lapsed without payment no longer count.
    setRows(((b.data as Row[]) ?? []).filter((r) => r.status === 'confirmed' || (r.hold_expires_at && Date.parse(r.hold_expires_at) > t)));
    setNow(t);
  }, [id, me]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!club || !rows) return <Loading />;

  function when(b: Booking) {
    const start = new Date(b.starts_at);
    return `${dayLabel(ymdInZone(start, club!.timezone))}, ${timeInZone(start, club!.timezone)}–${timeInZone(new Date(b.ends_at), club!.timezone)}`;
  }
  const price = (b: Booking) => formatPrice(b.price_cents, b.currency ?? club.currency);

  async function pay(b: Row) {
    setBusy(b.id);
    try {
      await payForBooking(b.id);
    } catch (e) {
      notify('Could not open payment', errorMessage(e));
    }
    await refreshAfterPayment(load);
    setBusy(null);
    syncReminders(me, { prompt: true });
  }

  async function cancel(b: Row) {
    const refund = b.paid_at ? `\n\nThe ${price(b)} you paid will be refunded in full to your card.` : '';
    if (!(await confirm('Cancel booking?', `${b.courts.name}, ${when(b)}${refund}`, 'Cancel booking', true))) return;
    const { data, error } = await supabase.rpc('cancel_booking', { p_booking: b.id });
    if (error) notify('Could not cancel', errorMessage(error));
    else {
      if ((data as Booking).refund_status === 'requested') {
        issueRefund(b.id);
        notify('Booking cancelled', `Your ${price(b)} refund is on its way. It usually reaches your card within 5–10 days.`);
      }
      syncReminders(me);
    }
    load();
  }

  return (
    <Screen>
      <Title>Upcoming</Title>
      <Muted>
        You can hold {club.max_active_bookings} upcoming booking{club.max_active_bookings === 1 ? '' : 's'} at {club.name}.
        Cancellations close {club.cancel_cutoff_minutes} minutes before start.
      </Muted>
      <View style={{ height: 14 }} />
      {rows.length === 0 && <Muted>No upcoming bookings.</Muted>}
      {rows.map((b) => {
        const unpaid = b.status === 'pending_payment';
        const locked = !unpaid && new Date(b.starts_at).getTime() - club.cancel_cutoff_minutes * 60000 < now;
        return (
          <Card key={b.id} style={unpaid ? { borderColor: colors.unpaid, borderWidth: 2 } : undefined}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 17, fontWeight: '700', color: colors.text }}>{b.courts.name}</Text>
                <Muted>{when(b)}</Muted>
                <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
                  {unpaid && <Badge label={`Unpaid · ${price(b)}`} tone="warn" />}
                  {!!b.paid_at && <Badge label={`Paid ${price(b)}`} tone="good" />}
                </View>
              </View>
              {locked ? <Muted>Can’t cancel</Muted> : <Button small variant="danger" title="Cancel" onPress={() => cancel(b)} />}
            </View>
            {unpaid && (
              <>
                <View style={{ height: 10 }} />
                <Muted>Pay by {timeInZone(new Date(b.hold_expires_at!), club.timezone)} to keep this slot.</Muted>
                <Button title={`Pay ${price(b)}`} onPress={() => pay(b)} loading={busy === b.id} />
              </>
            )}
          </Card>
        );
      })}
    </Screen>
  );
}
