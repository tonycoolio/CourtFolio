import { Link, router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Badge, Button, Card, colors, Field, headerRightStyle, Loading, Muted, Screen, Subtitle, Title } from '../components/ui';
import { useAuth } from '../lib/auth';
import { notify } from '../lib/dialogs';
import { errorMessage, supabase } from '../lib/supabase';
import type { Club, Membership } from '../lib/types';

type Row = Membership & { clubs: Pick<Club, 'id' | 'name'> };

function deviceTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export default function Clubs() {
  const { session } = useAuth();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [code, setCode] = useState('');
  const [clubName, setClubName] = useState('');
  const [busy, setBusy] = useState<'join' | 'create' | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('club_members')
      .select('club_id, user_id, role, status, tier, created_at, clubs(id, name)')
      .eq('user_id', session!.user.id)
      .order('created_at');
    if (error) notify('Could not load your clubs', errorMessage(error));
    setRows((data as unknown as Row[]) ?? []);
  }, [session]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function join() {
    if (!code.trim()) return;
    setBusy('join');
    const { data, error } = await supabase.rpc('join_club', { p_code: code.trim() });
    setBusy(null);
    if (error) return notify('Could not join', errorMessage(error));
    setCode('');
    if ((data as Membership).status === 'pending') {
      notify('Request sent', 'A club admin needs to approve your membership before you can book.');
    }
    load();
  }

  async function create() {
    if (clubName.trim().length < 2) return notify('Enter a club name');
    setBusy('create');
    const { data, error } = await supabase.rpc('create_club', { p_name: clubName.trim(), p_timezone: deviceTimeZone() });
    setBusy(null);
    if (error) return notify('Could not create club', errorMessage(error));
    setClubName('');
    setShowCreate(false);
    router.push({ pathname: '/club/[id]/admin', params: { id: (data as Club).id } });
  }

  if (!rows) return <Loading />;

  return (
    <Screen>
      <Stack.Screen
        options={{
          headerRight: () => (
            <View style={headerRightStyle}>
              <Link href="/account" asChild>
                <Pressable hitSlop={10}><Text style={{ color: '#fff', fontSize: 16, fontWeight: '600' }}>Account</Text></Pressable>
              </Link>
            </View>
          ),
        }}
      />
      <Title>Your clubs</Title>
      {rows.length === 0 && <Muted>You’re not in any clubs yet. Ask your club for its join code, or set up your club below.</Muted>}
      <View style={{ height: 12 }} />
      {rows.map((r) => {
        const active = r.status === 'active';
        return (
          <Pressable
            key={r.club_id}
            disabled={!active}
            onPress={() => router.push({ pathname: '/club/[id]', params: { id: r.club_id } })}
          >
            <Card style={{ flexDirection: 'row', alignItems: 'center', opacity: active ? 1 : 0.7 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 18, fontWeight: '700', color: colors.text }}>{r.clubs.name}</Text>
                <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
                  {r.status === 'active' && <Badge label={r.tier === 'off_peak' ? 'Off-peak member' : 'Peak member'} tone={r.tier === 'off_peak' ? 'warn' : 'neutral'} />}
                  {r.role === 'admin' && <Badge label="Admin" tone="good" />}
                  {r.status === 'pending' && <Badge label="Awaiting approval" tone="warn" />}
                  {r.status === 'suspended' && <Badge label="Suspended" />}
                </View>
              </View>
              {active && <Text style={{ fontSize: 22, color: colors.primary }}>›</Text>}
            </Card>
          </Pressable>
        );
      })}

      <Card>
        <Subtitle>Join a club</Subtitle>
        <Field label="Join code" value={code} onChangeText={setCode} placeholder="e.g. K7PX2M9Q" autoCapitalize="characters" autoCorrect={false} onSubmitEditing={join} />
        <Button title="Join" onPress={join} loading={busy === 'join'} />
      </Card>

      {showCreate ? (
        <Card>
          <Subtitle>Set up a new club</Subtitle>
          <Muted>You’ll be the club admin. You can add courts, set booking rules and invite members next.</Muted>
          <View style={{ height: 10 }} />
          <Field label="Club name" value={clubName} onChangeText={setClubName} placeholder="Riverside Tennis Club" />
          <Button title="Create club" onPress={create} loading={busy === 'create'} />
          <Button title="Cancel" variant="ghost" onPress={() => setShowCreate(false)} />
        </Card>
      ) : (
        <Button title="Set up a new club" variant="secondary" onPress={() => setShowCreate(true)} />
      )}
    </Screen>
  );
}
