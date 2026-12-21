import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';
import { Button, Card, Chip, Field, Muted, Screen, Subtitle } from '../components/ui';
import { useAuth } from '../lib/auth';
import { confirm, notify } from '../lib/dialogs';
import { ensurePermission, REMINDER_CHOICES, remindersSupported, syncReminders } from '../lib/reminders';
import { errorMessage, supabase } from '../lib/supabase';

export default function Account() {
  const { session } = useAuth();
  const userId = session!.user.id;
  const [name, setName] = useState('');
  const [reminder, setReminder] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    supabase.from('profiles').select('full_name, reminder_minutes').eq('id', userId).single()
      .then(({ data }) => {
        setName(data?.full_name ?? '');
        setReminder(data?.reminder_minutes ?? 60);
      });
  }, [userId]);

  async function save() {
    setSaving(true);
    const { error } = await supabase.from('profiles').update({ full_name: name.trim() }).eq('id', userId);
    setSaving(false);
    notify(error ? 'Could not save' : 'Saved', error ? errorMessage(error) : undefined);
  }

  async function chooseReminder(minutes: number) {
    const previous = reminder;
    setReminder(minutes);
    const { error } = await supabase.from('profiles').update({ reminder_minutes: minutes }).eq('id', userId);
    if (error) {
      setReminder(previous);
      return notify('Could not save reminder setting', errorMessage(error));
    }
    if (minutes > 0 && remindersSupported && !(await ensurePermission(true))) {
      const open = await confirm(
        'Notifications are turned off',
        'To get booking reminders, allow notifications for CourtFolio in Settings.',
        'Open Settings',
      );
      if (open) Linking.openSettings();
    }
    syncReminders(userId);
  }

  async function deleteAccount() {
    const ok = await confirm(
      'Delete your account?',
      'This permanently removes your account, your memberships and your bookings. This cannot be undone.',
      'Delete', true,
    );
    if (!ok) return;
    const { error } = await supabase.rpc('delete_my_account');
    if (error) return notify('Could not delete account', errorMessage(error));
    await supabase.auth.signOut();
  }

  return (
    <Screen>
      <Card>
        <Subtitle>Profile</Subtitle>
        <Muted>Signed in as {session?.user.email}</Muted>
        <View style={{ height: 12 }} />
        <Field label="Name shown on bookings" value={name} onChangeText={setName} />
        <Button title="Save" onPress={save} loading={saving} />
      </Card>
      <Card>
        <Subtitle>Booking reminders</Subtitle>
        <Muted>
          {remindersSupported
            ? 'Get a notification on this phone before each of your bookings.'
            : 'Reminders are sent as notifications by the CourtFolio phone app. Your choice here applies there too.'}
        </Muted>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 12 }}>
          {reminder !== null && REMINDER_CHOICES.map((c) => (
            <Chip key={c.minutes} label={c.minutes === 0 ? c.label : `${c.label} before`} selected={reminder === c.minutes} onPress={() => chooseReminder(c.minutes)} />
          ))}
        </View>
      </Card>
      <Button title="Sign out" variant="secondary" onPress={() => supabase.auth.signOut()} />
      <View style={{ height: 24 }} />
      <Button title="Delete account" variant="danger" onPress={deleteAccount} />
    </Screen>
  );
}
