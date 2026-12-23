// The providers this app can talk to. A new one is a folder next to this file and one line in the list.
import type { ModelInfo } from '../types.ts';
import { anthropic } from './anthropic/index.ts';
import { isNamed, unknownModel } from './catalogue.ts';
import type { ProviderDefinition } from './contract.ts';
import { deepseek } from './deepseek/index.ts';
import { gemini } from './gemini/index.ts';
import { grok } from './grok/index.ts';
import { openai } from './openai/index.ts';

export const providers: readonly ProviderDefinition[] = [anthropic, openai, gemini, deepseek, grok];

// A saved model name says whose model it is: "openai:gpt-6-luna". Names without a prefix belong to the first provider, because
// that is how conversations were saved before there was a second one.
const [unprefixed] = providers;
export const modelName = (provider: ProviderDefinition, id: string) => (provider === unprefixed ? id : `${provider.id}:${id}`);
export function findProvider(model: string): { provider: ProviderDefinition; id: string } | null {
  const at = model.indexOf(':');
  const provider = at < 0 ? unprefixed : providers.find(item => item.id === model.slice(0, at));
  return provider ? { provider, id: model.slice(at + 1) } : null;
}
export function providerOf(model: string): { provider: ProviderDefinition; id: string } {
  const found = findProvider(model);
  if (!found) throw new Error(`The model "${model}" belongs to a provider that this version of the app does not know.`);
  return found;
}
export function describeModel(model: string): ModelInfo {
  const found = findProvider(model);
  return found ? { ...found.provider.describe(found.id), id: model } : unknownModel(model);
}
// The model for simple work: the provider's own choice, among the models that can be used with the current key once they are known.
export function smallModel(provider: ProviderDefinition, offered: ModelInfo[]): string {
  const names = provider.smallModels.map(id => modelName(provider, id));
  return names.map(name => offered.find(model => isNamed(model.id, name))?.id).find(Boolean) ?? names[0];
}
// What a model name may look like. It comes from the page, from an imported file, and from settings, and ends up in requests and exports.
export const isModelName = (value: unknown): value is string =>
  typeof value === 'string' && /^([a-z]{1,30}:)?[a-zA-Z0-9._-]{1,150}$/.test(value) && findProvider(value) !== null;
