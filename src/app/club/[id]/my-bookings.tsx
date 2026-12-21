import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { Button, Card, colors, Loading, Muted, Screen, Title } from '../../../components/ui';
import { useAuth } from '../../../lib/auth';
import { confirm, notify } from '../../../lib/dialogs';
import { syncReminders } from '../../../lib/reminders';
import { errorMessage, supabase } from '../../../lib/supabase';
import { dayLabel, timeInZone, ymdInZone } from '../../../lib/time';
import type { Booking, Club } from '../../../lib/types';

type Row = Booking & { courts: { name: string } };

export default function MyBookings() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useAuth();
  const [club, setClub] = useState<Club | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    const [c, b] = await Promise.all([
      supabase.from('clubs').select('*').eq('id', id).single(),
      supabase.from('bookings').select('*, courts(name)')
        .eq('club_id', id).eq('user_id', session!.user.id).eq('kind', 'member').eq('status', 'confirmed')
        .gt('ends_at', new Date().toISOString()).order('starts_at'),
    ]);
    if (c.error || b.error) notify('Could not load bookings', errorMessage(c.error ?? b.error));
    setClub(c.data as Club);
    setRows((b.data as Row[]) ?? []);
    setNow(Date.now());
  }, [id, session]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!club || !rows) return <Loading />;

  async function cancel(b: Row) {
    if (!(await confirm('Cancel booking?', `${b.courts.name}, ${when(b)}`, 'Cancel booking', true))) return;
    const { error } = await supabase.rpc('cancel_booking', { p_booking: b.id });
    if (error) notify('Could not cancel', errorMessage(error));
    else syncReminders(session!.user.id);
    load();
  }

  function when(b: Booking) {
    const start = new Date(b.starts_at);
    return `${dayLabel(ymdInZone(start, club!.timezone))}, ${timeInZone(start, club!.timezone)}–${timeInZone(new Date(b.ends_at), club!.timezone)}`;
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
        const locked = new Date(b.starts_at).getTime() - club.cancel_cutoff_minutes * 60000 < now;
        return (
          <Card key={b.id} style={{ flexDirection: 'row', alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 17, fontWeight: '700', color: colors.text }}>{b.courts.name}</Text>
              <Muted>{when(b)}</Muted>
            </View>
            {locked ? <Muted>Can’t cancel</Muted> : <Button small variant="danger" title="Cancel" onPress={() => cancel(b)} />}
          </Card>
        );
      })}
    </Screen>
  );
}
