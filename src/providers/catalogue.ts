// The models an app version knows without asking: their names, limits, thinking levels, and prices.
import type { Effort, ModelInfo, Price, Rate, ThinkingLevel, ThinkingSupport } from '../types.ts';

export interface CatalogueEntry extends Omit<ModelInfo, 'id'> {
  price: Price;
}
export type Catalogue = Record<string, CatalogueEntry>;

export const allEfforts: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
// These models decide themselves how much to think. The effort level steers it. `off`: what they accept besides that.
// The first argument is what happens when nothing is asked for.
export const thinks = (unasked: Exclude<ThinkingLevel, 'auto'>, off: ThinkingLevel[] = [], efforts = allEfforts): ThinkingSupport => ({
  known: true,
  levels: ['auto', ...efforts, ...off],
  default: unasked
});
// The same from a provider's own list of levels, where 'none' means no thinking at all. Levels this app has no name for are left out.
export function listedThinking(levels: unknown, unasked: unknown): ThinkingSupport | undefined {
  if (!Array.isArray(levels) || !levels.length) return undefined;
  const efforts = allEfforts.filter(effort => levels.includes(effort));
  const preset = [...efforts, 'off' as const].find(level => level === (unasked === 'none' ? 'off' : unasked));
  return {
    known: true,
    levels: ['auto', ...efforts, ...(levels.includes('none') ? ['off' as const] : [])],
    ...(preset ? { default: preset } : {})
  };
}
// A provider that keeps the beginning of a request without charging for it. The two lifetimes cost the same there.
export const keepsForFree = (input: number, output: number, cacheRead: number): Rate => ({
  input,
  output,
  cacheRead,
  cacheWrite: input,
  cacheWriteLong: input
});
// The same prices some times over: for long requests, or for the busy hours.
export const times = (rate: Rate, factor: number, outputFactor = factor): Rate =>
  Object.fromEntries(
    Object.entries(rate).map(([kind, amount]) => [kind, amount * (kind === 'output' ? outputFactor : factor)])
  ) as unknown as Rate;

// A model can also be named by the day it was released: claude-haiku-4-5-20251001, gpt-6-luna-2026-05-18.
const releaseDay = /^-(\d{8}|\d{4}-\d{2}-\d{2})$/;
export const isNamed = (id: string, name: string) => id === name || (id.startsWith(name) && releaseDay.test(id.slice(name.length)));
export function findModel(catalogue: Catalogue, id: string): CatalogueEntry | undefined {
  const known = Object.hasOwn(catalogue, id) ? id : Object.keys(catalogue).find(name => isNamed(id, name));
  return known === undefined ? undefined : catalogue[known];
}
// A model this version has never heard of can still be used, with the default amount of thinking and a price the user enters.
export const unknownModel = (id: string): ModelInfo => ({ id, name: id, thinking: { known: false, levels: ['auto'] } });
export function describeFrom(catalogue: Catalogue, id: string): ModelInfo {
  const entry = findModel(catalogue, id);
  if (!entry) return unknownModel(id);
  const { price, ...about } = entry;
  return { id, ...about };
}
