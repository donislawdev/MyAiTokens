// Small choices kept in this browser only: the theme, folded groups, whether to notify. The app works the same without them, so a
// browser that does not allow storage (or has something else stored there) simply gets the usual value.
export function readPreference<T>(name: string, usual: T, valid: (value: unknown) => value is T): T {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(name) ?? 'null');
    return valid(value) ? value : usual;
  } catch {
    return usual;
  }
}
export function savePreference(name: string, value: unknown) {
  try {
    localStorage.setItem(name, JSON.stringify(value));
  } catch {
    /* It lasts until the page is closed. */
  }
}
export const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
export const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
