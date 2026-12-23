// The GPT models this app version knows. The list of the API holds only names, and also models for sound, images, and search.
import type { ModelInfo, Rate, ThinkingSupport } from '../../types.ts';
import {
  allEfforts,
  describeFrom,
  findModel,
  isNamed,
  keepsForFree,
  thinks,
  times,
  type Catalogue,
  type CatalogueEntry
} from '../catalogue.ts';
import { isText, type JsonObject } from '../../values.ts';

// Compared with the Pricing page and the page of every model.
export const checked = '2026-12-22';

// From GPT-5.6 on, saving the beginning of a request costs extra, and more for twelve hours than for thirty minutes.
const rate = (input: number, output: number, cacheRead: number): Rate => ({
  input,
  output,
  cacheRead,
  cacheWrite: input * 1.25,
  cacheWriteLong: input * 2.5
});
const gpt = (name: string, price: Rate, thinking: ThinkingSupport, long = true): CatalogueEntry => ({
  name: `GPT-${name}`,
  price: long ? { ...price, threshold: 272000, high: times(price, 2, 1.5) } : price,
  thinking,
  maxInput: long ? 922000 : 272000,
  maxOutput: 128000,
  images: true,
  pdf: true
});
const older = (unasked: 'medium' | 'off') =>
  thinks(
    unasked,
    ['off'],
    allEfforts.filter(effort => effort !== 'max')
  );

export const catalogue: Catalogue = {
  'gpt-6.3-astra': gpt('6.3 Astra', rate(8, 40, 0.4), thinks('medium')),
  'gpt-6.2-astra': gpt('6.2 Astra', rate(8, 40, 0.4), thinks('medium')),
  'gpt-6.2-sol': gpt('6.2 Sol', rate(2, 10, 0.1), thinks('medium')),
  'gpt-6.1-sol': gpt('6.1 Sol', rate(2, 10, 0.1), thinks('medium')),
  'gpt-6.1-terra': gpt('6.1 Terra', rate(1, 5, 0.05), thinks('medium', ['off'])),
  'gpt-6-astra': gpt('6 Astra', rate(10, 50, 1), thinks('medium')),
  'gpt-6-sol': gpt('6 Sol', rate(2, 10, 0.2), thinks('medium', ['off'])),
  'gpt-6-luna': gpt('6 Luna', rate(0.1, 0.5, 0.01), thinks('medium', ['off'])),
  'gpt-5.6-sol': gpt('5.6 Sol', rate(5, 30, 0.5), thinks('medium', ['off'])),
  'gpt-5.6-terra': gpt('5.6 Terra', rate(2, 12, 0.2), thinks('medium', ['off'])),
  'gpt-5.6-luna': gpt('5.6 Luna', rate(0.2, 1.2, 0.02), thinks('medium', ['off'])),
  'gpt-5.5': gpt('5.5', keepsForFree(5, 30, 0.5), older('medium')),
  'gpt-5.4': gpt('5.4', keepsForFree(2.5, 15, 0.25), older('off')),
  'gpt-5.4-mini': gpt('5.4 mini', keepsForFree(0.75, 4.5, 0.075), older('off'), false),
  'gpt-5.4-nano': gpt('5.4 nano', keepsForFree(0.2, 1.25, 0.02), older('off'), false)
};

// A newer model of one of the four families can be used before this app knows it. Its price has to be entered first.
const family = /^gpt-\d+(\.\d+)?-(astra|sol|terra|luna)$/;
export function fromList({ data }: JsonObject): ModelInfo[] {
  const ids = (Array.isArray(data) ? data : []).map(model => model?.id).filter(isText);
  const wanted = ids.filter(id => findModel(catalogue, id) || family.test(id));
  // The name with a date is the same model as the one without.
  return wanted.filter(id => !wanted.some(name => name !== id && isNamed(id, name))).map(id => describeFrom(catalogue, id));
}
// The models for which the app can decide what is saved, and for how long.
export const savesOnRequest = (id: string) => !/^gpt-5\.[0-5](-|$)/.test(id);
