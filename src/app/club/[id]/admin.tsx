import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Platform, Share, Text, View } from 'react-native';
import { Badge, Button, Card, Chip, colors, Field, Loading, Muted, Screen, Subtitle, ToggleRow } from '../../../components/ui';
import { useAuth } from '../../../lib/auth';
import { choose, confirm, notify } from '../../../lib/dialogs';
import { errorMessage, supabase } from '../../../lib/supabase';
import type { Club, Court, Membership } from '../../../lib/types';

type MemberRow = Membership & { profiles: { full_name: string; email: string | null } | null };

const SLOT_CHOICES = [30, 45, 60, 90, 120];
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

export default function Admin() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useAuth();
  const me = session!.user.id;
  const [club, setClub] = useState<Club | null>(null);
  const [form, setForm] = useState<Record<string, string | boolean | number>>({});
  const [courts, setCourts] = useState<Court[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [newCourt, setNewCourt] = useState({ name: '', surface: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const [c, ct, m] = await Promise.all([
      supabase.from('clubs').select('*').eq('id', id).single(),
      supabase.from('courts').select('*').eq('club_id', id).order('sort_order').order('name'),
      supabase.from('club_members').select('*, profiles(full_name, email)').eq('club_id', id).order('created_at'),
    ]);
    if (c.error) return notify('Could not load club', errorMessage(c.error));
    const cl = c.data as Club;
    setClub(cl);
    setForm({
      name: cl.name,
      open_time: cl.open_time.slice(0, 5),
      close_time: cl.close_time.slice(0, 5),
      slot_minutes: cl.slot_minutes,
      max_advance_days: String(cl.max_advance_days),
      max_active_bookings: String(cl.max_active_bookings),
      cancel_cutoff_minutes: String(cl.cancel_cutoff_minutes),
      require_approval: cl.require_approval,
    });
    setCourts((ct.data as Court[]) ?? []);
    setMembers((m.data as MemberRow[]) ?? []);
  }, [id]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!club) return <Loading />;

  const set = (k: string) => (v: string | boolean | number) => setForm((f) => ({ ...f, [k]: v }));

  async function saveRules() {
    const open = String(form.open_time), close = String(form.close_time);
    if (!HM.test(open) || !HM.test(close) || open >= close) {
      return notify('Check opening hours', 'Use 24-hour times like 07:00 and 22:00, with opening before closing.');
    }
    const ints = ['max_advance_days', 'max_active_bookings', 'cancel_cutoff_minutes'].map((k) => Number(form[k]));
    if (ints.some((n) => !Number.isInteger(n) || n < 0)) return notify('Check the numbers', 'Use whole numbers.');
    setSaving(true);
    const { error } = await supabase.from('clubs').update({
      name: String(form.name).trim(),
      open_time: open, close_time: close,
      slot_minutes: Number(form.slot_minutes),
      max_advance_days: ints[0], max_active_bookings: ints[1], cancel_cutoff_minutes: ints[2],
      require_approval: Boolean(form.require_approval),
    }).eq('id', club!.id);
    setSaving(false);
    if (error) return notify('Could not save', errorMessage(error));
    notify('Booking rules saved');
    load();
  }

  async function shareCode() {
    const message = `Join ${club!.name} on CourtFolio with code ${club!.join_code}`;
    if (Platform.OS === 'web') {
      if (navigator.clipboard) await navigator.clipboard.writeText(message);
      return notify('Copied invite', message);
    }
    Share.share({ message });
  }

  async function newCode() {
    if (!(await confirm('Create a new join code?', 'The old code will stop working. Existing members are not affected.', 'New code'))) return;
    const { error } = await supabase.rpc('regenerate_join_code', { p_club: club!.id });
    if (error) notify('Could not change code', errorMessage(error));
    load();
  }

  async function addCourt() {
    if (!newCourt.name.trim()) return notify('Give the court a name');
    const { error } = await supabase.from('courts').insert({
      club_id: club!.id, name: newCourt.name.trim(), surface: newCourt.surface.trim(), sort_order: courts.length + 1,
    });
    if (error) return notify('Could not add court', errorMessage(error));
    setNewCourt({ name: '', surface: '' });
    load();
  }

  async function courtAction(c: Court) {
    const pick = await choose(c.name, c.is_active ? 'Open for booking' : 'Closed for booking',
      [c.is_active ? 'Close for booking' : 'Reopen for booking', 'Delete court']);
    if (pick === 0) {
      const { error } = await supabase.from('courts').update({ is_active: !c.is_active }).eq('id', c.id);
      if (error) notify('Could not update court', errorMessage(error));
    }
    if (pick === 1 && await confirm(`Delete ${c.name}?`, 'All of its bookings, past and future, are deleted too.', 'Delete', true)) {
      const { error } = await supabase.from('courts').delete().eq('id', c.id);
      if (error) notify('Could not delete court', errorMessage(error));
    }
    load();
  }

  async function updateMember(m: MemberRow, patch: Partial<Membership>) {
    const { error } = await supabase.from('club_members').update(patch).eq('club_id', m.club_id).eq('user_id', m.user_id);
    if (error) notify('Could not update member', errorMessage(error));
    load();
  }

  async function removeMember(m: MemberRow) {
    if (!(await confirm('Remove member?', `${m.profiles?.full_name || 'This member'} will lose access to ${club!.name}.`, 'Remove', true))) return;
    const { error } = await supabase.from('club_members').delete().eq('club_id', m.club_id).eq('user_id', m.user_id);
    if (error) notify('Could not remove member', errorMessage(error));
    load();
  }

  async function memberAction(m: MemberRow) {
    const options = [
      m.role === 'admin' ? 'Make regular member' : 'Make admin',
      m.status === 'suspended' ? 'Reactivate' : 'Suspend',
      'Remove from club',
    ];
    const pick = await choose(m.profiles?.full_name || 'Member', m.profiles?.email ?? '', options);
    if (pick === 0) updateMember(m, { role: m.role === 'admin' ? 'member' : 'admin' });
    if (pick === 1) updateMember(m, { status: m.status === 'suspended' ? 'active' : 'suspended' });
    if (pick === 2) removeMember(m);
  }

  const pending = members.filter((m) => m.status === 'pending');
  const others = members.filter((m) => m.status !== 'pending');

  return (
    <Screen>
      <Stack.Screen options={{ title: `Manage ${club.name}` }} />

      <Card>
        <Subtitle>Invite members</Subtitle>
        <Muted>Members join by entering this code in the app.</Muted>
        <Text selectable style={{ fontSize: 32, fontWeight: '800', letterSpacing: 4, color: colors.primaryDark, marginVertical: 10 }}>
          {club.join_code}
        </Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Button title="Share code" onPress={shareCode} /></View>
          <View style={{ flex: 1 }}><Button title="New code" variant="secondary" onPress={newCode} /></View>
        </View>
      </Card>

      {pending.length > 0 && (
        <Card style={{ borderColor: colors.accent, borderWidth: 2 }}>
          <Subtitle>Waiting for approval ({pending.length})</Subtitle>
          {pending.map((m) => (
            <View key={m.user_id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '600', color: colors.text }}>{m.profiles?.full_name || 'Unnamed'}</Text>
                <Muted>{m.profiles?.email ?? ''}</Muted>
              </View>
              <Button small title="Approve" onPress={() => updateMember(m, { status: 'active' })} />
              <View style={{ width: 6 }} />
              <Button small variant="danger" title="Decline" onPress={() => removeMember(m)} />
            </View>
          ))}
        </Card>
      )}

      <Card>
        <Subtitle>Courts</Subtitle>
        {courts.length === 0 && <Muted>No courts yet. Add your first court below.</Muted>}
        {courts.map((c) => (
          <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '600', color: colors.text }}>{c.name}</Text>
              {!!c.surface && <Muted>{c.surface}</Muted>}
            </View>
            {!c.is_active && <Badge label="Closed" tone="warn" />}
            <Button small variant="ghost" title="Edit" onPress={() => courtAction(c)} />
          </View>
        ))}
        <View style={{ height: 10 }} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Field label="New court" placeholder="Court 3" value={newCourt.name} onChangeText={(name) => setNewCourt((n) => ({ ...n, name }))} /></View>
          <View style={{ flex: 1 }}><Field label="Surface (optional)" placeholder="Hard / Clay / Grass" value={newCourt.surface} onChangeText={(surface) => setNewCourt((n) => ({ ...n, surface }))} /></View>
        </View>
        <Button title="Add court" variant="secondary" onPress={addCourt} />
      </Card>

      <Card>
        <Subtitle>Booking rules</Subtitle>
        <Field label="Club name" value={String(form.name)} onChangeText={set('name')} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Field label="Opens (24h)" value={String(form.open_time)} onChangeText={set('open_time')} placeholder="07:00" /></View>
          <View style={{ flex: 1 }}><Field label="Closes (24h)" value={String(form.close_time)} onChangeText={set('close_time')} placeholder="22:00" /></View>
        </View>
        <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 }}>Booking length</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 6 }}>
          {SLOT_CHOICES.map((n) => <Chip key={n} label={`${n} min`} selected={form.slot_minutes === n} onPress={() => set('slot_minutes')(n)} />)}
        </View>
        <Field label="How many days ahead members can book" value={String(form.max_advance_days)} onChangeText={set('max_advance_days')} keyboardType="number-pad" />
        <Field label="Max upcoming bookings per member" value={String(form.max_active_bookings)} onChangeText={set('max_active_bookings')} keyboardType="number-pad" />
        <Field label="Cancellation cutoff (minutes before start)" value={String(form.cancel_cutoff_minutes)} onChangeText={set('cancel_cutoff_minutes')} keyboardType="number-pad" />
        <ToggleRow label="New members need admin approval" value={Boolean(form.require_approval)} onChange={set('require_approval')} />
        <Muted>Time zone: {club.timezone}</Muted>
        <View style={{ height: 8 }} />
        <Button title="Save rules" onPress={saveRules} loading={saving} />
      </Card>

      <Card>
        <Subtitle>Members ({others.length})</Subtitle>
        {others.map((m) => (
          <View key={m.user_id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '600', color: colors.text }}>
                {m.profiles?.full_name || 'Unnamed'}{m.user_id === me ? ' (you)' : ''}
              </Text>
              <View style={{ flexDirection: 'row', gap: 6, marginTop: 2 }}>
                {m.role === 'admin' && <Badge label="Admin" tone="good" />}
                {m.status === 'suspended' && <Badge label="Suspended" tone="warn" />}
              </View>
            </View>
            <Button small variant="ghost" title="Edit" onPress={() => memberAction(m)} />
          </View>
        ))}
      </Card>
    </Screen>
  );
}
