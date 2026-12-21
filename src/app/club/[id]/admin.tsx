import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Platform, Share, Text, TextInput, View } from 'react-native';
import { Badge, Button, Card, Chip, colors, Field, Loading, Muted, Screen, styles, Subtitle, ToggleRow } from '../../../components/ui';
import { useAuth } from '../../../lib/auth';
import { choose, confirm, notify } from '../../../lib/dialogs';
import { errorMessage, supabase } from '../../../lib/supabase';
import { formatPrice, parsePrice, priceInputValue } from '../../../lib/money';
import { callPayments, openStripePage } from '../../../lib/payments';
import { describePeakPeriod, type PeakPeriod } from '../../../lib/time';
import type { Club, Court, Membership, MemberTier, PaymentAccountStatus } from '../../../lib/types';

type MemberRow = Membership & { profiles: { full_name: string; email: string | null } | null };

const SLOT_CHOICES = [30, 45, 60, 90, 120];
const CURRENCIES = ['gbp', 'eur', 'usd', 'aud', 'cad', 'nzd'];
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const TIER_LABEL: Record<MemberTier, string> = { peak: 'Peak', off_peak: 'Off-peak' };

type PeakRow = PeakPeriod & { id: string };

export default function Admin() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useAuth();
  const me = session!.user.id;
  const [club, setClub] = useState<Club | null>(null);
  const [form, setForm] = useState<Record<string, string | boolean | number>>({});
  const [courts, setCourts] = useState<Court[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [newCourt, setNewCourt] = useState({ name: '', surface: '', price: '' });
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [account, setAccount] = useState<PaymentAccountStatus | null>(null);
  const [stripeBusy, setStripeBusy] = useState(false);
  const [peakRows, setPeakRows] = useState<PeakRow[]>([]);
  const [newPeak, setNewPeak] = useState({ days: [1, 2, 3, 4, 5], start: '17:00', end: '21:00' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const [c, ct, m, pa, pk] = await Promise.all([
      supabase.from('clubs').select('*').eq('id', id).single(),
      supabase.from('courts').select('*').eq('club_id', id).order('sort_order').order('name'),
      supabase.from('club_members').select('*, profiles(full_name, email)').eq('club_id', id).order('created_at'),
      supabase.from('club_payment_accounts').select('club_id, charges_enabled, details_submitted').eq('club_id', id).maybeSingle(),
      supabase.from('club_peak_periods').select('id, days, start_time, end_time').eq('club_id', id).order('created_at'),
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
    const courtRows = (ct.data as Court[]) ?? [];
    setCourts(courtRows);
    setPrices(Object.fromEntries(courtRows.map((x) => [x.id, priceInputValue(x.price_cents, cl.currency)])));
    setMembers((m.data as MemberRow[]) ?? []);
    setAccount((pa.data as PaymentAccountStatus | null) ?? null);
    setPeakRows((pk.data as PeakRow[]) ?? []);
    return pa.data as PaymentAccountStatus | null;
  }, [id]);

  // On opening (and on returning from Stripe): refresh the club's Stripe status if setup is
  // unfinished, and retry any refunds that didn't go through first time.
  const syncStripe = useCallback(async () => {
    const pa = await load();
    if (!pa) return;
    if (!pa.charges_enabled) {
      try {
        await callPayments({ action: 'account', club_id: id });
        await load();
      } catch (e) {
        console.warn('Could not refresh Stripe status', e);
      }
    }
    callPayments({ action: 'refund-club', club_id: id }).catch((e) => console.warn('Refund retry failed', e));
  }, [id, load]);

  useFocusEffect(useCallback(() => { syncStripe(); }, [syncStripe]));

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
    const price = parsePrice(newCourt.price, club!.currency);
    if (price === null) return notify('Check the price', 'Enter an amount like 12 or 12.50, or leave it empty for free.');
    const { error } = await supabase.from('courts').insert({
      club_id: club!.id, name: newCourt.name.trim(), surface: newCourt.surface.trim(), sort_order: courts.length + 1,
      price_cents: price,
    });
    if (error) return notify('Could not add court', errorMessage(error));
    setNewCourt({ name: '', surface: '', price: '' });
    load();
  }

  const changedPrices = courts.filter((c) => prices[c.id] !== priceInputValue(c.price_cents, club.currency));

  async function savePrices() {
    for (const c of changedPrices) {
      const price = parsePrice(prices[c.id] ?? '', club!.currency);
      if (price === null) return notify('Check the price', `${c.name}: enter an amount like 12 or 12.50, or leave it empty for free.`);
      const { error } = await supabase.from('courts').update({ price_cents: price }).eq('id', c.id);
      if (error) return notify('Could not save prices', errorMessage(error));
    }
    notify('Prices saved', 'New prices apply to bookings made from now on.');
    load();
  }

  async function stripe(action: 'connect' | 'dashboard') {
    setStripeBusy(true);
    try {
      const { url } = await callPayments<{ url: string }>({ action, club_id: club!.id });
      await openStripePage(url);
      await syncStripe();
    } catch (e) {
      notify('Stripe', errorMessage(e));
    } finally {
      setStripeBusy(false);
    }
  }

  async function setCurrency(currency: string) {
    if (currency === club!.currency) return;
    const ok = await confirm('Change currency?', `Court prices will be charged in ${currency.toUpperCase()}. Existing bookings keep the price they were made at.`, 'Change');
    if (!ok) return;
    const { error } = await supabase.from('clubs').update({ currency }).eq('id', club!.id);
    if (error) notify('Could not change currency', errorMessage(error));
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
    const otherTier: MemberTier = m.tier === 'peak' ? 'off_peak' : 'peak';
    const options = [
      `Make ${TIER_LABEL[otherTier].toLowerCase()} member`,
      m.role === 'admin' ? 'Remove admin rights' : 'Make admin',
      m.status === 'suspended' ? 'Reactivate' : 'Suspend',
      'Remove from club',
    ];
    const details = `${TIER_LABEL[m.tier]} member${m.role === 'admin' ? ', admin' : ''}${m.profiles?.email ? `\n${m.profiles.email}` : ''}`;
    const pick = await choose(m.profiles?.full_name || 'Member', details, options);
    if (pick === 0) updateMember(m, { tier: otherTier });
    if (pick === 1) updateMember(m, { role: m.role === 'admin' ? 'member' : 'admin' });
    if (pick === 2) updateMember(m, { status: m.status === 'suspended' ? 'active' : 'suspended' });
    if (pick === 3) removeMember(m);
  }

  async function approve(m: MemberRow) {
    const pick = await choose(`Approve ${m.profiles?.full_name || 'member'}`, 'Which membership do they have?', ['Peak member', 'Off-peak member']);
    if (pick === 0) updateMember(m, { status: 'active', tier: 'peak' });
    if (pick === 1) updateMember(m, { status: 'active', tier: 'off_peak' });
  }

  function toggleDay(day: number) {
    setNewPeak((p) => ({ ...p, days: p.days.includes(day) ? p.days.filter((d) => d !== day) : [...p.days, day].sort() }));
  }

  async function addPeak() {
    if (newPeak.days.length === 0) return notify('Pick at least one day');
    if (!HM.test(newPeak.start) || !HM.test(newPeak.end) || newPeak.start >= newPeak.end) {
      return notify('Check the times', 'Use 24-hour times like 17:00 and 21:00, with the start before the end.');
    }
    const { error } = await supabase.from('club_peak_periods').insert({
      club_id: club!.id, days: newPeak.days, start_time: newPeak.start, end_time: newPeak.end,
    });
    if (error) return notify('Could not add peak hours', errorMessage(error));
    load();
  }

  async function removePeak(p: PeakRow) {
    if (!(await confirm('Remove peak hours?', `${describePeakPeriod(p)} will no longer be peak time.`, 'Remove', true))) return;
    const { error } = await supabase.from('club_peak_periods').delete().eq('id', p.id);
    if (error) notify('Could not remove peak hours', errorMessage(error));
    load();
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
              <Button small title="Approve" onPress={() => approve(m)} />
              <View style={{ width: 6 }} />
              <Button small variant="danger" title="Decline" onPress={() => removeMember(m)} />
            </View>
          ))}
        </Card>
      )}

      <Card>
        <Subtitle>Payments</Subtitle>
        {!account && (
          <Muted>To charge court fees, connect your club’s Stripe account. Members pay by card when they book and the money goes straight to your club.</Muted>
        )}
        {account && !account.charges_enabled && (
          <Muted>Stripe setup isn’t finished yet. Members can’t book priced courts until it is.</Muted>
        )}
        {account?.charges_enabled && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Badge label="Taking payments" tone="good" />
            <Muted>Payouts and refunds are in your Stripe dashboard.</Muted>
          </View>
        )}
        <View style={{ height: 8 }} />
        {account?.charges_enabled ? (
          <Button title="Open Stripe dashboard" variant="secondary" onPress={() => stripe('dashboard')} loading={stripeBusy} />
        ) : (
          <Button title={account ? 'Continue Stripe setup' : 'Connect Stripe'} onPress={() => stripe('connect')} loading={stripeBusy} />
        )}
        <View style={{ height: 10 }} />
        <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 }}>Currency</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {(CURRENCIES.includes(club.currency) ? CURRENCIES : [...CURRENCIES, club.currency]).map((cur) => (
            <Chip key={cur} label={cur.toUpperCase()} selected={club.currency === cur} onPress={() => setCurrency(cur)} />
          ))}
        </View>
      </Card>

      <Card>
        <Subtitle>Courts</Subtitle>
        {courts.some((c) => c.price_cents > 0) && !account?.charges_enabled && (
          <Muted>Some courts have a price, so members can’t book them until Stripe is set up.</Muted>
        )}
        {courts.length === 0 && <Muted>No courts yet. Add your first court below.</Muted>}
        {courts.map((c) => (
          <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '600', color: colors.text }}>{c.name}</Text>
              {!!c.surface && <Muted>{c.surface}</Muted>}
            </View>
            {!c.is_active && <Badge label="Closed" tone="warn" />}
            <TextInput
              accessibilityLabel={`${c.name} price`}
              value={prices[c.id] ?? ''}
              onChangeText={(v) => setPrices((p) => ({ ...p, [c.id]: v }))}
              placeholder="Free"
              placeholderTextColor={colors.muted}
              keyboardType="decimal-pad"
              style={[styles.input, { width: 88, paddingVertical: 6, textAlign: 'right' }]}
            />
            <Button small variant="ghost" title="Edit" onPress={() => courtAction(c)} />
          </View>
        ))}
        <View style={{ height: 10 }} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Field label="New court" placeholder="Court 3" value={newCourt.name} onChangeText={(name) => setNewCourt((n) => ({ ...n, name }))} /></View>
          <View style={{ flex: 1 }}><Field label="Surface (optional)" placeholder="Hard / Clay / Grass" value={newCourt.surface} onChangeText={(surface) => setNewCourt((n) => ({ ...n, surface }))} /></View>
        </View>
        <Field
          label={`Price per booking in ${club.currency.toUpperCase()} (empty = free)`} placeholder="Free" keyboardType="decimal-pad"
          value={newCourt.price} onChangeText={(price) => setNewCourt((n) => ({ ...n, price }))}
        />
        <Button title="Add court" variant="secondary" onPress={addCourt} />
        {changedPrices.length > 0 && (
          <Button title={`Save ${changedPrices.length === 1 ? 'price' : 'prices'}`} onPress={savePrices} />
        )}
        {courts.some((c) => c.price_cents > 0) && (
          <Muted>Prices are per {club.slot_minutes}-minute booking, e.g. {formatPrice(courts.find((c) => c.price_cents > 0)!.price_cents, club.currency)}.</Muted>
        )}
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
        <Subtitle>Peak hours</Subtitle>
        <Muted>
          Peak members can book any time. Off-peak members can only book slots outside these hours.
          {peakRows.length === 0 ? ' With no peak hours set, everyone can book any time.' : ''}
        </Muted>
        <View style={{ height: 8 }} />
        {peakRows.map((p) => (
          <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4 }}>
            <Text style={{ flex: 1, fontWeight: '600', color: colors.text }}>{describePeakPeriod(p)}</Text>
            <Button small variant="ghost" title="Remove" onPress={() => removePeak(p)} />
          </View>
        ))}
        <View style={{ height: 8 }} />
        <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 }}>Add peak hours</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {DAY_NAMES.map((name, i) => (
            <Chip key={name} label={name} selected={newPeak.days.includes(i + 1)} onPress={() => toggleDay(i + 1)} />
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Field label="From (24h)" value={newPeak.start} onChangeText={(start) => setNewPeak((p) => ({ ...p, start }))} placeholder="17:00" /></View>
          <View style={{ flex: 1 }}><Field label="To (24h)" value={newPeak.end} onChangeText={(end) => setNewPeak((p) => ({ ...p, end }))} placeholder="21:00" /></View>
        </View>
        <Button title="Add peak hours" variant="secondary" onPress={addPeak} />
      </Card>

      <Card>
        <Subtitle>Members ({others.length})</Subtitle>
        <Muted>
          {others.filter((m) => m.tier === 'peak').length} peak · {others.filter((m) => m.tier === 'off_peak').length} off-peak · {others.filter((m) => m.role === 'admin').length} admin{others.filter((m) => m.role === 'admin').length === 1 ? '' : 's'}.
          A club always keeps at least one admin, so make someone else an admin before stepping down.
        </Muted>
        <View style={{ height: 6 }} />
        {others.map((m) => (
          <View key={m.user_id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '600', color: colors.text }}>
                {m.profiles?.full_name || 'Unnamed'}{m.user_id === me ? ' (you)' : ''}
              </Text>
              <View style={{ flexDirection: 'row', gap: 6, marginTop: 2 }}>
                <Badge label={TIER_LABEL[m.tier]} tone={m.tier === 'peak' ? 'neutral' : 'warn'} />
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
