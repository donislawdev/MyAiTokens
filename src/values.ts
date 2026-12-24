// Small checks for values whose type is not known: request bodies, tool input from a model, JSON files, and caught errors.
export type JsonObject = Record<string, unknown>;
export const isObject = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);
export const isInteger = (value: unknown): value is number => Number.isInteger(value);
export const isText = (value: unknown): value is string => typeof value === 'string';
// The same for reading an answer of an API, where a part that is missing or has another form counts as empty.
export const asObject = (value: unknown): JsonObject => (isObject(value) ? value : {});
export const asObjects = (value: unknown): JsonObject[] => (Array.isArray(value) ? value.filter(isObject) : []);
export const asText = (value: unknown): string => (isText(value) ? value : '');
export const asCount = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);
export const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
// Every text inside a value, with the names in front of what they name.
export function textsIn(value: unknown): string[] {
  if (isText(value)) return [value];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  return isObject(value) ? Object.entries(value).flatMap(([name, part]) => [name, ...textsIn(part)]) : [];
}
// A number with what it counts: 1 file, 3 files.
export const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;
// Many files are read, and Git is started, a few at a time.
export function* chunks<T>(list: T[], size: number): Generator<T[]> {
  for (let start = 0; start < list.length; start += size) yield list.slice(start, start + size);
}
// The text without these characters at its end. A pattern such as /x+$/ starts again at each of them, so a long row of them takes minutes.
export function withoutEnd(text: string, characters: string): string {
  let end = text.length;
  while (end > 0 && characters.includes(text[end - 1])) end--;
  return text.slice(0, end);
}

// Anything can be thrown, so a caught error is read through these.
export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : isObject(error) && isText(error.message) ? error.message : String(error);
// The HTTP status an API answered with, when there was an answer at all.
export const errorStatus = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return isInteger(status) ? status : undefined;
};
// The code of a file system or process error, such as ENOENT.
export const errorCode = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return isText(code) ? code : undefined;
};
// The folder of Windows. The variable is missing only in a very bare environment.
export const windowsFolder = (environment: Record<string, string | undefined> = process.env): string =>
  environment.SystemRoot || environment.windir || String.raw`C:\Windows`;
