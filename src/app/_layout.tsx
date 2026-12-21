import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Text, View } from 'react-native';
import { colors, Loading, styles } from '../components/ui';
import { AuthProvider, useAuth } from '../lib/auth';
import { isConfigured } from '../lib/supabase';
import { useReminders } from '../lib/useReminders';

function RootStack() {
  const { session, loading } = useAuth();
  useReminders();
  if (!isConfigured) {
    return (
      <View style={styles.center}>
        <Text style={styles.subtitle}>Almost there</Text>
        <Text style={[styles.muted, { textAlign: 'center' }]}>
          Copy .env.example to .env and add your Supabase URL and anon key, then restart the app.
        </Text>
      </View>
    );
  }
  if (loading) return <Loading />;
  const signedIn = Boolean(session);
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.primary },
        headerTintColor: '#fff',
        headerTitleStyle: { fontWeight: '700' },
        contentStyle: { backgroundColor: colors.bg },
      }}
    >
      <Stack.Protected guard={signedIn} redirectTo="sign-in">
        <Stack.Screen name="index" options={{ title: 'CourtFolio' }} />
        <Stack.Screen name="account" options={{ title: 'Account' }} />
        <Stack.Screen name="new-club" options={{ title: 'New club' }} />
        <Stack.Screen name="club/[id]/index" options={{ title: 'Book a court' }} />
        <Stack.Screen name="club/[id]/my-bookings" options={{ title: 'My bookings' }} />
        <Stack.Screen name="club/[id]/admin" options={{ title: 'Manage club' }} />
      </Stack.Protected>
      <Stack.Screen name="payment-complete" options={{ title: 'CourtFolio', headerBackVisible: false }} />
      <Stack.Protected guard={!signedIn} redirectTo="index">
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <AuthProvider>
      <StatusBar style="light" />
      <RootStack />
    </AuthProvider>
  );
}
