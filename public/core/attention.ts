// Telling the user that something happened while they were looking elsewhere: in the title of the tab and, if they want, as a notification.
import { appName } from './brand.ts';
import { isFlag, readPreference, savePreference } from './preferences.ts';

export const wantsNotifications = () => readPreference('notify', false, isFlag);
// Returns what stands in the way, if anything.
export async function useNotifications(on: boolean): Promise<'' | 'missing' | 'blocked'> {
  if (on && !('Notification' in globalThis)) return 'missing';
  if (on && Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') return 'blocked';
  savePreference('notify', on);
  return '';
}
export function attention(title: string, text = '') {
  if (!document.hidden && document.hasFocus()) return;
  if (document.hidden) document.title = `(!) ${title} - ${appName}`;
  if (!wantsNotifications() || !('Notification' in globalThis) || Notification.permission !== 'granted') return;
  try {
    const note = new Notification(title, { body: text, tag: 'attention', icon: '/icon.svg' });
    note.onclick = () => {
      globalThis.focus();
      note.close();
    };
  } catch {
    /* Some systems do not let a page notify. The title still says it. */
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) document.title = appName;
});
