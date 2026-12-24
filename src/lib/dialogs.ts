import { Alert, Platform } from 'react-native';

// React Native's Alert does nothing on web, so fall back to the browser dialogs there.

export function notify(title: string, message?: string) {
  if (Platform.OS === 'web') window.alert(message ? `${title}\n\n${message}` : title);
  else Alert.alert(title, message);
}

export function confirm(title: string, message: string, confirmText = 'OK', destructive = false): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: confirmText, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );
}

/** Lets the user pick one of several actions. Resolves to the chosen index, or -1. */
export function choose(title: string, message: string, options: string[]): Promise<number> {
  if (Platform.OS === 'web') {
    // Browsers have no multi-button dialog: confirm each option in turn.
    for (let i = 0; i < options.length; i++) {
      if (window.confirm(`${title}\n\n${message}\n\n${options[i]}?`)) return Promise.resolve(i);
    }
    return Promise.resolve(-1);
  }
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      ...options.map((text, i) => ({ text, onPress: () => resolve(i) })),
      { text: 'Cancel', style: 'cancel' as const, onPress: () => resolve(-1) },
    ], { cancelable: true, onDismiss: () => resolve(-1) }),
  );
}
