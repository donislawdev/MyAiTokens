// The texts of the interface. A language is one file with the same keys as en.ts. The rest of the page only knows the keys.
import { en, locale } from './en.ts';

type Forms = { one: string; other: string };
export type TextKey = keyof typeof en;
// The names between braces: "{count} files in {folder}" needs count and folder. A key that misses one of them is an error in the type check.
type Names<Text extends string> = Text extends `${string}{${infer Name}}${infer Rest}` ? Name | Names<Rest> : never;
type Needs<K extends TextKey> = K extends TextKey
  ? (typeof en)[K] extends infer Value
    ? Value extends { other: infer Text extends string }
      ? Names<Text> | 'count'
      : Value extends string
        ? Names<Value>
        : never
    : never
  : never;
type Values<K extends TextKey, V> = [Needs<K>] extends [never] ? [] : [values: Record<Needs<K>, V>];

const number = new Intl.NumberFormat(locale);
const plural = new Intl.PluralRules(locale);
const texts: Record<TextKey, string | Forms> = en;

function sentence(key: TextKey, values: Record<string, unknown> = {}): string {
  const text = texts[key];
  return typeof text === 'string' ? text : text[plural.select(Number(values.count)) === 'one' ? 'one' : 'other'];
}
const shown = (value: unknown) => (typeof value === 'number' ? number.format(value) : String(value));

export function t<K extends TextKey>(key: K, ...[values]: Values<K, string | number>): string {
  const given: Record<string, unknown> = values ?? {};
  return sentence(key, given).replace(/\{(\w+)\}/g, (_, name) => shown(given[name]));
}
// The same, for a sentence with something other than plain text in the middle of it: a file name in its own typeface, a link.
export function rich<K extends TextKey>(key: K, ...[values]: Values<K, string | number | Node>): (string | Node)[] {
  const given: Record<string, unknown> = values ?? {};
  return sentence(key, given)
    .split(/(\{\w+\})/)
    .filter(Boolean)
    .map(part => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      const value = name === undefined ? part : given[name];
      return value instanceof Node ? value : shown(value);
    });
}

// --- Numbers and times, the way this language writes them ---
const usd = (digits: number) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
const cents = usd(2);
const fine = usd(4);
// A request often costs less than a cent, so small amounts get more digits. Zero is just zero.
export const money = (amount: number) => (amount !== 0 && Math.abs(amount) < 1 ? fine : cents).format(amount);
export const wholeMoney = (amount: number) => cents.format(amount);
// The most that something can cost, rounded up so that it is never more than what the text says.
export const mostMoney = (amount: number) => cents.format(Math.ceil(Number((amount * 100).toFixed(6))) / 100);
const short = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
export const compact = (count: number) => short.format(count);
export const percent = (share: number) => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(share);
// "+40%", "-75%", and "0%" for no difference.
export const difference = (share: number) =>
  new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }).format(share);
export const plainNumber = (value: number) => number.format(value);
export const dateTime = (value: string) => new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
export const day = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
export const country = (code: string) => new Intl.DisplayNames(locale, { type: 'region' }).of(code) ?? code;
export function fileSize(bytes: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'];
  const step = bytes < 1000 ? 0 : Math.min(3, Math.floor(Math.log10(bytes) / 3));
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: units[step],
    unitDisplay: step ? 'short' : 'long',
    maximumFractionDigits: step > 1 ? 1 : 0
  }).format(bytes / 1000 ** step);
}
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? t('time.minutes', { minutes, seconds: String(seconds % 60).padStart(2, '0') }) : t('time.seconds', { seconds });
}
