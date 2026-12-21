// Web version: browsers get no booking reminders. The phone version is notifications.native.ts;
// Metro picks the right file for each platform. Keep the two files' exports in step.
import type { ScheduledReminder } from './types';

export const notificationsSupported = false;

export async function ensurePermission(_prompt: boolean): Promise<boolean> {
  return false;
}

export async function replaceScheduled(_prefix: string, _reminders: ScheduledReminder[]): Promise<void> {}

/** The in-app path from the notification the user last tapped, if any. */
export function useTappedNotificationUrl(): string | null {
  return null;
}
