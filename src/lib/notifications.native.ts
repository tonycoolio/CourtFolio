// iOS/Android version of notifications.ts. Keep the two files' exports in step.
import * as Notifications from 'expo-notifications';
import type { ScheduledReminder } from './types';

export const notificationsSupported = true;

// Show reminders even when the app is open.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** Asks for notification permission if it hasn't been asked yet. Returns whether granted. */
export async function ensurePermission(prompt: boolean): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!prompt || !current.canAskAgain) return false;
  return (await Notifications.requestPermissionsAsync()).granted;
}

/** Cancels this app's scheduled notifications whose id starts with `prefix`, then schedules `reminders`. */
export async function replaceScheduled(prefix: string, reminders: ScheduledReminder[]): Promise<void> {
  const existing = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(
    existing
      .filter((n) => n.identifier.startsWith(prefix))
      .map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)),
  );
  for (const r of reminders) {
    await Notifications.scheduleNotificationAsync({
      identifier: r.identifier,
      content: { title: r.title, body: r.body, sound: 'default', data: { url: r.url } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: r.fireAt },
    });
  }
}

/** The in-app path from the notification the user last tapped, if any. */
export function useTappedNotificationUrl(): string | null {
  const response = Notifications.useLastNotificationResponse();
  const url = response?.notification.request.content.data?.url;
  return typeof url === 'string' ? url : null;
}
