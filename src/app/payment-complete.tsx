// Stripe sends people here after Checkout or Stripe onboarding (see payments-core.ts
// returnUrl). With app=1 they came from the phone app, so hand straight back to it.
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { Platform, Text, View } from 'react-native';
import { Button, Card, colors, Muted, Screen } from '../components/ui';

const MESSAGES: Record<string, { title: string; body: string }> = {
  'booking:success': { title: 'Payment received', body: 'Thanks! Your booking is confirmed. It can take a few seconds to show as paid.' },
  'booking:cancelled': { title: 'Payment not completed', body: 'You haven’t been charged. Your slot stays held for a short while: you can pay from My bookings.' },
  'connect:done': { title: 'Stripe details saved', body: 'Back in Manage club you’ll see whether your club can take payments yet.' },
  'connect:retry': { title: 'That link has expired', body: 'Go back to Manage club and tap Continue Stripe setup again.' },
};

export default function PaymentComplete() {
  const { kind = 'booking', club = '', status = 'success', app } = useLocalSearchParams<{
    kind?: string; club?: string; status?: string; app?: string;
  }>();
  const message = MESSAGES[`${kind}:${status}`] ?? MESSAGES['booking:success'];
  const path = kind === 'connect' ? 'admin' : 'my-bookings';
  const appUrl = `courtfolio://club/${club}/${path}`;
  const fromApp = app === '1' && Platform.OS === 'web';

  useEffect(() => {
    if (fromApp && /^[0-9a-f-]{36}$/.test(club)) window.location.href = appUrl;
  }, [fromApp, club, appUrl]);

  return (
    <Screen>
      <View style={{ alignItems: 'center', marginTop: 48, marginBottom: 20 }}>
        <Text style={{ fontSize: 44 }}>{status === 'success' || status === 'done' ? '✅' : '↩️'}</Text>
      </View>
      <Card>
        <Text style={{ fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: 8 }}>{message.title}</Text>
        <Muted>{message.body}</Muted>
        <View style={{ height: 16 }} />
        {fromApp ? (
          <Button title="Return to CourtFolio" onPress={() => { window.location.href = appUrl; }} />
        ) : (
          <Button
            title={kind === 'connect' ? 'Back to Manage club' : 'Go to My bookings'}
            onPress={() => router.replace(club ? `/club/${club}/${path}` as never : '/')}
          />
        )}
      </Card>
    </Screen>
  );
}
