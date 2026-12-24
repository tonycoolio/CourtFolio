import type { ReactNode } from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View,
  type StyleProp, type TextInputProps, type ViewStyle,
} from 'react-native';

export const colors = {
  primary: '#1F7A4D',
  primaryDark: '#15573A',
  primarySoft: '#E3F2EA',
  accent: '#D4E157',
  bg: '#F6F7F5',
  card: '#FFFFFF',
  text: '#1B1F1D',
  muted: '#6B746F',
  border: '#DDE2DE',
  danger: '#C0392B',
  dangerSoft: '#FBE9E7',
  taken: '#ECEFF1',
  blocked: '#FFF3E0',
  mine: '#1F7A4D',
  unpaid: '#FFD54F',
  peak: '#B5651D',
};

export function Screen({ children, scroll = true }: { children: ReactNode; scroll?: boolean }) {
  if (!scroll) return <View style={[styles.screen, styles.screenPad]}>{children}</View>;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.screenPad} keyboardShouldPersistTaps="handled">
      <View style={styles.maxWidth}>{children}</View>
    </ScrollView>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function Subtitle({ children }: { children: ReactNode }) {
  return <Text style={styles.subtitle}>{children}</Text>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <Text style={styles.muted}>{children}</Text>;
}

type ButtonProps = {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  loading?: boolean;
  small?: boolean;
};

export function Button({ title, onPress, variant = 'primary', disabled, loading, small }: ButtonProps) {
  const v = buttonVariants[variant];
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button, small && styles.buttonSmall,
        { backgroundColor: v.bg, borderColor: v.border },
        (pressed || disabled) && { opacity: disabled ? 0.5 : 0.8 },
      ]}
    >
      {loading ? <ActivityIndicator color={v.fg} /> : <Text style={[styles.buttonText, small && styles.buttonTextSmall, { color: v.fg }]}>{title}</Text>}
    </Pressable>
  );
}

const buttonVariants = {
  primary: { bg: colors.primary, fg: '#fff', border: colors.primary },
  secondary: { bg: colors.card, fg: colors.primary, border: colors.primary },
  danger: { bg: colors.card, fg: colors.danger, border: colors.danger },
  ghost: { bg: 'transparent', fg: colors.primary, border: 'transparent' },
};

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput placeholderTextColor={colors.muted} style={styles.input} {...props} />
    </View>
  );
}

export function ToggleRow({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={[styles.row, styles.field]}>
      <Text style={[styles.label, { flex: 1, marginBottom: 0 }]}>{label}</Text>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: colors.primary }} />
    </View>
  );
}

export function Chip({ label, selected, onPress }: { label: string; selected?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected && styles.chipSelected]} accessibilityRole="button" accessibilityState={{ selected }}>
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: 'neutral' | 'good' | 'warn' }) {
  const bg = tone === 'good' ? colors.primarySoft : tone === 'warn' ? colors.blocked : colors.taken;
  return <Text style={[styles.badge, { backgroundColor: bg }]}>{label}</Text>;
}

export function Loading() {
  return <View style={styles.center}><ActivityIndicator size="large" color={colors.primary} /></View>;
}

/** Spacing for header buttons; the web header has no built-in right inset. */
export const headerRightStyle = { flexDirection: 'row' as const, gap: 16, paddingRight: Platform.OS === 'web' ? 16 : 0 };

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  screenPad: { padding: 16, paddingBottom: 48 },
  maxWidth: { width: '100%', maxWidth: 760, alignSelf: 'center' },
  card: {
    backgroundColor: colors.card, borderRadius: 14, padding: 16, marginBottom: 14,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  title: { fontSize: 22, fontWeight: '700', color: colors.text, marginBottom: 6 },
  subtitle: { fontSize: 17, fontWeight: '600', color: colors.text, marginBottom: 10 },
  muted: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  button: {
    borderRadius: 10, paddingVertical: 12, paddingHorizontal: 18, alignItems: 'center',
    justifyContent: 'center', borderWidth: 1.5, marginVertical: 4, minHeight: 46,
  },
  buttonSmall: { paddingVertical: 6, paddingHorizontal: 12, minHeight: 34 },
  buttonText: { fontSize: 16, fontWeight: '600' },
  buttonTextSmall: { fontSize: 14 },
  field: { marginBottom: 12 },
  label: { fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 },
  input: {
    borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12,
    paddingVertical: 10, fontSize: 16, backgroundColor: '#fff', color: colors.text,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chip: {
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1,
    borderColor: colors.border, backgroundColor: colors.card, marginRight: 8, marginBottom: 8,
  },
  chipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 14, color: colors.text, fontWeight: '500' },
  chipTextSelected: { color: '#fff' },
  badge: {
    fontSize: 12, fontWeight: '600', color: colors.text, paddingHorizontal: 8, paddingVertical: 3,
    borderRadius: 8, overflow: 'hidden', alignSelf: 'flex-start',
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: colors.bg },
});
