// The Gemini models this app version knows, and what they cost on a given day.
import type { ModelInfo, Price, Rate, ThinkingSupport } from '../../types.ts';
import { asObjects, asText, type JsonObject } from '../../values.ts';
import { describeFrom, findModel, keepsForFree, thinks, times, type Catalogue, type CatalogueEntry } from '../catalogue.ts';

// Compared with the Models, Pricing, and Thinking pages.
export const checked = '2026-12-22';

const model = (name: string, price: Price, thinking: ThinkingSupport): CatalogueEntry => ({
  name: `Gemini ${name}`,
  price,
  thinking,
  maxInput: 1048576,
  maxOutput: 65536,
  images: true,
  pdf: true
});
const catalogue: Catalogue = {
  'gemini-4-carbon': model('Carbon', keepsForFree(4, 20, 0.2), thinks('medium', [], ['low', 'medium', 'high'])),
  'gemini-4-neon': model('Neon', keepsForFree(3, 15, 0.15), thinks('high', [], ['low', 'medium', 'high', 'xhigh'])),
  'gemini-helium': model('Helium', keepsForFree(1.5, 7.5, 0.075), thinks('high', ['minimal'], ['low', 'medium', 'high', 'xhigh'])),
  'gemini-4-hydrogen': model('Hydrogen', keepsForFree(1.5, 7.5, 0.075), thinks('high', [], ['low', 'medium', 'high', 'xhigh'])),
  'gemini-3.8-flash': model('3.8 Flash', keepsForFree(1.5, 7.5, 0.15), thinks('medium', [], ['low', 'medium', 'high'])),
  'gemini-3.6-flash': model('3.6 Flash', keepsForFree(1.5, 7.5, 0.15), thinks('medium', ['minimal'], ['low', 'medium', 'high'])),
  'gemini-3.5-flash-lite': model('3.5 Flash-Lite', keepsForFree(0.3, 2.5, 0.03), thinks('minimal', ['minimal'], ['low', 'medium', 'high'])),
  'gemini-3.1-pro-preview': model(
    '3.1 Pro Preview',
    { ...keepsForFree(2, 12, 0.2), threshold: 200000, high: keepsForFree(4, 18, 0.4) },
    thinks('high', [], ['low', 'medium', 'high'])
  ),
  'gemini-3.1-flash-lite': model(
    '3.1 Flash-Lite',
    keepsForFree(0.25, 1.5, 0.025),
    thinks('minimal', ['minimal'], ['low', 'medium', 'high'])
  )
};
export const modelIds = Object.keys(catalogue);
export const describe = (id: string) => describeFrom(catalogue, id);

// These two cost half as much until the end of 2026.
const halfPrice = { ids: ['gemini-3.8-flash', 'gemini-3.6-flash'], until: Date.UTC(2027, 0, 1) };
// From this day on, Gemini 4 charges a quarter more for input that it saves for the next request.
const paidSaving = Date.UTC(2027, 0, 12);
export const isGemini4 = (id: string) => /^gemini-(4-|helium)/.test(id);
// What this one reads again from an earlier request costs as much in a batch as outside of it, so it is not counted as saved there.
export const savedAtFullPrice = (id: string) => id.startsWith('gemini-3.1-pro');
export function price(id: string, at: Date): Price | null {
  const usual = findModel(catalogue, id)?.price;
  if (!usual) return null;
  if (halfPrice.ids.includes(id) && at.getTime() < halfPrice.until) return times(usual, 0.5);
  const saving: Partial<Rate> =
    isGemini4(id) && at.getTime() >= paidSaving ? { cacheWrite: usual.input * 1.25, cacheWriteLong: usual.input * 1.25 } : {};
  return { ...usual, ...saving };
}

// The list also holds models for images, sound, video, and robots, and names that point to a different model every few months.
const special = /image|banana|tts|live|audio|transcribe|translate|embedding|robotics|omni|computer-use|customtools|latest/;
export const fromList = ({ models }: JsonObject): ModelInfo[] =>
  asObjects(models).flatMap(({ name, displayName, inputTokenLimit, outputTokenLimit, supportedGenerationMethods: methods }) => {
    const id = asText(name).replace(/^models\//, '');
    const known = describe(id);
    if (!id.startsWith('gemini-') || special.test(id) || (Array.isArray(methods) && !methods.includes('generateContent'))) return [];
    return [
      {
        ...known,
        name: known.name === id ? asText(displayName) || id : known.name,
        ...(typeof inputTokenLimit === 'number' ? { maxInput: inputTokenLimit } : {}),
        ...(typeof outputTokenLimit === 'number' ? { maxOutput: outputTokenLimit } : {})
      }
    ];
  });
