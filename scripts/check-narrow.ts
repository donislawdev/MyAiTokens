// The same screens as in check-screens.ts on a small window and on a phone, where the sides lie over the conversation.
import { checkScreens } from './faults.ts';

await checkScreens([
  { theme: 'dark', width: 1000 },
  { theme: 'light', width: 390 }
]);
