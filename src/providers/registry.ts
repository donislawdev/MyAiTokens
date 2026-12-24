// The providers this app can talk to. A new one is a folder next to this file and one line in the list.
import type { ModelInfo } from '../types.ts';
import { anthropic } from './anthropic/index.ts';
import { isNamed, unknownModel } from './catalogue.ts';
import type { LocalProvider, OnlineProvider, ProviderDefinition } from './contract.ts';
import { isText } from '../values.ts';
import { deepseek } from './deepseek/index.ts';
import { gemini } from './gemini/index.ts';
import { grok } from './grok/index.ts';
import { lmstudio } from './lmstudio/index.ts';
import { ollama } from './ollama/index.ts';
import { openai } from './openai/index.ts';

export const onlineProviders: readonly OnlineProvider[] = [anthropic, openai, gemini, deepseek, grok];
export const localProviders: readonly LocalProvider[] = [ollama, lmstudio];
export const providers: readonly ProviderDefinition[] = [...onlineProviders, ...localProviders];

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
// The model for simple work: the provider's own choice, among the models that can be used with the current key once they are known. Empty
// for a program on this computer, where another model would first have to be loaded in the place of the one in use.
export function smallModel(provider: ProviderDefinition, offered: ModelInfo[]): string {
  const names = provider.smallModels.map(id => modelName(provider, id));
  return names.map(name => offered.find(model => isNamed(model.id, name))?.id).find(Boolean) ?? names[0] ?? '';
}
// The model that helps with a conversation (a summary, the explorer): the chosen one, or none. Whoever talks to a model on this computer can
// count on everything staying here, so a helper that would send the conversation to a company is passed over.
export const helperFor = (model: string, chosen: string): string =>
  chosen && providerOf(model).provider.local && !providerOf(chosen).provider.local ? '' : chosen;
// What a model name may look like. It comes from the page, from an imported file, and from settings, and ends up in requests and exports.
const usualName = /^[\w.-]+$/;
export function isModelName(value: unknown): value is string {
  const found = isText(value) && value.length <= 180 ? findProvider(value) : null;
  return !!found && found.id.length <= 150 && (found.provider.names ?? usualName).test(found.id);
}
