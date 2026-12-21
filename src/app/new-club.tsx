import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { PeakHoursInput } from '../components/PeakHoursInput';
import { Button, Card, Chip, colors, Field, Muted, Screen, styles, Subtitle, Title, ToggleRow } from '../components/ui';
import { buildClubSetup, guessCurrency, type ClubSetupForm } from '../lib/clubSetup';
import { notify } from '../lib/dialogs';
import { errorMessage, supabase } from '../lib/supabase';
import { describePeakPeriod } from '../lib/time';
import type { Club } from '../lib/types';

const CURRENCIES = ['gbp', 'eur', 'usd', 'aud', 'cad', 'nzd'];

function deviceTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export default function NewClub() {
  const [form, setForm] = useState<ClubSetupForm>(() => ({
    name: '',
    timezone: deviceTimeZone(),
    currency: guessCurrency(),
    courts: [{ name: 'Court 1', surface: '', price: '' }, { name: 'Court 2', surface: '', price: '' }],
    usesTiers: false,
    peaks: [],
    defaultTier: 'peak',
    requireApproval: true,
  }));
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof ClubSetupForm>(k: K, v: ClubSetupForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const setCourt = (i: number, patch: Partial<ClubSetupForm['courts'][number]>) =>
    set('courts', form.courts.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const anyPriced = form.courts.some((c) => c.price.trim() !== '' && c.price.trim() !== '0');
  const currencyLabel = form.currency.toUpperCase();

  async function create() {
    const built = buildClubSetup(form);
    if (!built.ok) return notify('Almost there', built.error);
    setSaving(true);
    const { data, error } = await supabase.rpc('create_club_with_setup', built.params);
    setSaving(false);
    if (error) return notify('Could not create club', errorMessage(error));
    router.replace({ pathname: '/club/[id]/admin', params: { id: (data as Club).id } });
  }

  return (
    <Screen>
      <Title>Set up your club</Title>
      <Muted>You’ll be the club’s admin. Everything here can be changed later in Manage club.</Muted>
      <View style={{ height: 14 }} />

      <Card>
        <Subtitle>Your club</Subtitle>
        <Field label="Club name" value={form.name} onChangeText={(v) => set('name', v)} placeholder="Riverside Tennis Club" />
        <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 }}>Currency</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {(CURRENCIES.includes(form.currency) ? CURRENCIES : [...CURRENCIES, form.currency]).map((c) => (
            <Chip key={c} label={c.toUpperCase()} selected={form.currency === c} onPress={() => set('currency', c)} />
          ))}
        </View>
        <Muted>Time zone: {form.timezone}</Muted>
      </Card>

      <Card>
        <Subtitle>Courts and prices</Subtitle>
        <Muted>Price per booking in {currencyLabel}. Leave it empty for a free court.</Muted>
        <View style={{ height: 10 }} />
        {form.courts.map((c, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <TextInput
              accessibilityLabel={`Court ${i + 1} name`} value={c.name} onChangeText={(name) => setCourt(i, { name })}
              placeholder={`Court ${i + 1}`} placeholderTextColor={colors.muted} style={[styles.input, { flex: 1, minWidth: 0 }]}
            />
            <TextInput
              accessibilityLabel={`Court ${i + 1} price`} value={c.price} onChangeText={(price) => setCourt(i, { price })}
              placeholder="Free" placeholderTextColor={colors.muted} keyboardType="decimal-pad"
              style={[styles.input, { width: 90, textAlign: 'right' }]}
            />
            <Pressable
              accessibilityLabel={`Remove court ${i + 1}`} hitSlop={8} disabled={form.courts.length === 1}
              onPress={() => set('courts', form.courts.filter((_, j) => j !== i))}
            >
              <Text style={{ fontSize: 22, color: form.courts.length === 1 ? colors.border : colors.muted, width: 20, textAlign: 'center' }}>×</Text>
            </Pressable>
          </View>
        ))}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button small variant="secondary" title="Add a court" onPress={() => set('courts', [...form.courts, { name: `Court ${form.courts.length + 1}`, surface: '', price: '' }])} />
          </View>
          {form.courts.length > 1 && form.courts[0].price.trim() !== '' && (
            <View style={{ flex: 1 }}>
              <Button small variant="ghost" title="Same price for all" onPress={() => set('courts', form.courts.map((c) => ({ ...c, price: form.courts[0].price })))} />
            </View>
          )}
        </View>
        {anyPriced && (
          <Muted>To take card payments you’ll connect your club’s Stripe account next. Until then, members can only book free courts.</Muted>
        )}
      </Card>

      <Card>
        <Subtitle>Membership tiers</Subtitle>
        <ToggleRow label="Peak and off-peak memberships" value={form.usesTiers} onChange={(v) => set('usesTiers', v)} />
        <Muted>
          {form.usesTiers
            ? 'Peak members can book any time. Off-peak members can only book outside your peak hours.'
            : 'Off: every member can book any time. Turn on to sell cheaper off-peak memberships.'}
        </Muted>
        {form.usesTiers && (
          <>
            <View style={{ height: 12 }} />
            <Text style={{ fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 6 }}>Peak hours</Text>
            {form.peaks.length === 0 && <Muted>None yet. Add at least one window below.</Muted>}
            {form.peaks.map((p, i) => (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 2 }}>
                <Text style={{ flex: 1, fontWeight: '600', color: colors.text }}>{describePeakPeriod({ days: p.days, start_time: p.start, end_time: p.end })}</Text>
                <Button small variant="ghost" title="Remove" onPress={() => set('peaks', form.peaks.filter((_, j) => j !== i))} />
              </View>
            ))}
            <View style={{ height: 8 }} />
            <PeakHoursInput existing={form.peaks} onAdd={(p) => set('peaks', [...form.peaks, p])} />
            <View style={{ height: 12 }} />
            <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 }}>New members join as</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              <Chip label="Peak members" selected={form.defaultTier === 'peak'} onPress={() => set('defaultTier', 'peak')} />
              <Chip label="Off-peak members" selected={form.defaultTier === 'off_peak'} onPress={() => set('defaultTier', 'off_peak')} />
            </View>
            <Muted>You can change any member’s tier later. You’re a peak member as the club’s first admin.</Muted>
          </>
        )}
      </Card>

      <Card>
        <Subtitle>Joining</Subtitle>
        <ToggleRow label="New members need admin approval" value={form.requireApproval} onChange={(v) => set('requireApproval', v)} />
        <Muted>You’ll get a join code to share once the club is created.</Muted>
      </Card>

      <Button title="Create club" onPress={create} loading={saving} />
    </Screen>
  );
}
