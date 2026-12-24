import { useState } from 'react';
import { Text, View } from 'react-native';
import { peakDraftError, PEAK_PRESETS, type PeakDraft } from '../lib/clubSetup';
import { notify } from '../lib/dialogs';
import { Button, Chip, colors, Field } from './ui';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Pick days and times for a peak-hours window, or tap a common preset. */
export function PeakHoursInput({ onAdd, existing }: {
  onAdd: (p: PeakDraft) => void;
  /** Already-added windows, so presets aren't offered twice. */
  existing: { days: number[]; start: string; end: string }[];
}) {
  const [draft, setDraft] = useState<PeakDraft>({ days: [1, 2, 3, 4, 5], start: '17:00', end: '21:00' });
  const key = (p: { days: number[]; start: string; end: string }) => `${[...p.days].sort().join(',')} ${p.start.slice(0, 5)}-${p.end.slice(0, 5)}`;
  const taken = new Set(existing.map(key));
  const presets = PEAK_PRESETS.filter((p) => !taken.has(key(p)));

  function toggleDay(day: number) {
    setDraft((p) => ({ ...p, days: p.days.includes(day) ? p.days.filter((d) => d !== day) : [...p.days, day].sort() }));
  }

  function add() {
    const problem = peakDraftError(draft);
    if (problem) return notify('Check the peak hours', problem);
    onAdd(draft);
  }

  return (
    <View>
      {presets.length > 0 && (
        <>
          <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 }}>Quick add</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 6 }}>
            {presets.map((p) => (
              <Chip key={p.label} label={`+ ${p.label} ${p.start}–${p.end}`} onPress={() => onAdd({ days: p.days, start: p.start, end: p.end })} />
            ))}
          </View>
        </>
      )}
      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 }}>Or choose days and times</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {DAY_NAMES.map((name, i) => (
          <Chip key={name} label={name} selected={draft.days.includes(i + 1)} onPress={() => toggleDay(i + 1)} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}><Field label="From (24h)" value={draft.start} onChangeText={(start) => setDraft((p) => ({ ...p, start }))} placeholder="17:00" /></View>
        <View style={{ flex: 1 }}><Field label="To (24h)" value={draft.end} onChangeText={(end) => setDraft((p) => ({ ...p, end }))} placeholder="21:00" /></View>
      </View>
      <Button title="Add peak hours" variant="secondary" onPress={add} />
    </View>
  );
}
