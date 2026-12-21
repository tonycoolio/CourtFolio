import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { Button, Card, colors, Field, Muted, Screen } from '../components/ui';
import { notify } from '../lib/dialogs';
import { errorMessage, supabase } from '../lib/supabase';

export default function SignIn() {
  const [mode, setMode] = useState<'signIn' | 'signUp'>('signIn');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!email.trim() || password.length < 6) {
      notify('Check your details', 'Enter your email and a password of at least 6 characters.');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'signIn') {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
      } else {
        if (!name.trim()) throw new Error('Please enter your name so your club knows who booked.');
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { full_name: name.trim() } },
        });
        if (error) throw error;
        if (!data.session) {
          notify('Check your email', 'We sent you a link to confirm your account. Then sign in here.');
          setMode('signIn');
        }
      }
    } catch (e) {
      notify(mode === 'signIn' ? 'Could not sign in' : 'Could not sign up', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function resetPassword() {
    if (!email.trim()) return notify('Enter your email first');
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim());
    notify(error ? 'Could not send reset email' : 'Password reset email sent', error ? errorMessage(error) : undefined);
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen>
        <View style={{ alignItems: 'center', marginTop: 48, marginBottom: 28 }}>
          <Text style={{ fontSize: 44 }}>🎾</Text>
          <Text style={{ fontSize: 30, fontWeight: '800', color: colors.primaryDark }}>CourtFolio</Text>
          <Muted>Book your club's courts in seconds.</Muted>
        </View>
        <Card>
          {mode === 'signUp' && (
            <Field label="Your name" value={name} onChangeText={setName} placeholder="Alex Smith" autoComplete="name" textContentType="name" />
          )}
          <Field
            label="Email" value={email} onChangeText={setEmail} placeholder="you@example.com"
            autoCapitalize="none" keyboardType="email-address" autoComplete="email" textContentType="emailAddress"
          />
          <Field
            label="Password" value={password} onChangeText={setPassword} secureTextEntry placeholder="At least 6 characters"
            autoComplete={mode === 'signIn' ? 'current-password' : 'new-password'}
            textContentType={mode === 'signIn' ? 'password' : 'newPassword'} onSubmitEditing={submit}
          />
          <Button title={mode === 'signIn' ? 'Sign in' : 'Create account'} onPress={submit} loading={busy} />
          <Button
            variant="ghost"
            title={mode === 'signIn' ? 'New here? Create an account' : 'Already have an account? Sign in'}
            onPress={() => setMode(mode === 'signIn' ? 'signUp' : 'signIn')}
          />
          {mode === 'signIn' && <Button variant="ghost" small title="Forgot password?" onPress={resetPassword} />}
        </Card>
      </Screen>
    </KeyboardAvoidingView>
  );
}
