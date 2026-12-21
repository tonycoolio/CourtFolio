import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Field, Muted, Screen, Subtitle } from '../components/ui';
import { useAuth } from '../lib/auth';
import { confirm, notify } from '../lib/dialogs';
import { errorMessage, supabase } from '../lib/supabase';

export default function Account() {
  const { session } = useAuth();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    supabase.from('profiles').select('full_name').eq('id', session!.user.id).single()
      .then(({ data }) => setName(data?.full_name ?? ''));
  }, [session]);

  async function save() {
    setSaving(true);
    const { error } = await supabase.from('profiles').update({ full_name: name.trim() }).eq('id', session!.user.id);
    setSaving(false);
    notify(error ? 'Could not save' : 'Saved', error ? errorMessage(error) : undefined);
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
      <Button title="Sign out" variant="secondary" onPress={() => supabase.auth.signOut()} />
      <View style={{ height: 24 }} />
      <Button title="Delete account" variant="danger" onPress={deleteAccount} />
    </Screen>
  );
}
