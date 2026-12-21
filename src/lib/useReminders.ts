import { router } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useAuth } from './auth';
import { useTappedNotificationUrl } from './notifications';
import { clearReminders, remindersSupported, syncReminders } from './reminders';

/** Keeps this phone's booking reminders in step with the signed-in member's bookings. */
export function useReminders() {
  const { session } = useAuth();
  const userId = session?.user.id;
  const tappedUrl = useTappedNotificationUrl();

  useEffect(() => {
    if (!remindersSupported) return;
    if (!userId) {
      clearReminders();
      return;
    }
    syncReminders(userId);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncReminders(userId);
    });
    return () => sub.remove();
  }, [userId]);

  // Tapping a reminder opens that club's "My bookings".
  useEffect(() => {
    if (userId && tappedUrl?.startsWith('/club/')) router.push(tappedUrl as never);
  }, [tappedUrl, userId]);
}
