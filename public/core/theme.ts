// The colour themes. The colours are in styles/themes.css. boot.ts applies the saved choice before the page is drawn.
import { readPreference, savePreference } from './preferences.ts';

// The first one is used until the user chooses.
export const themes = ['dark', 'light', 'dusk'] as const;
type Theme = (typeof themes)[number];
const isTheme = (value: unknown): value is Theme => (themes as readonly unknown[]).includes(value);

export const currentTheme = (): Theme => readPreference('theme', themes[0], isTheme);
export function useTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  savePreference('theme', theme);
}
