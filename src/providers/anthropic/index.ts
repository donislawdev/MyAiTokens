// Claude, by Anthropic.
import { describeFrom, findModel } from '../catalogue.ts';
import type { ProviderDefinition } from '../contract.ts';
import { AnthropicClient } from './client.ts';
import { catalogue, checked } from './models.ts';

export const anthropic: ProviderDefinition = {
  id: 'anthropic',
  assistant: 'Claude',
  company: 'Anthropic',
  checked,
  environment: { key: 'ANTHROPIC_API_KEY', workspace: 'ANTHROPIC_WORKSPACE_ID' },
  keyPage: 'https://platform.claude.com/settings/keys',
  pricingPage: 'https://platform.claude.com/docs/en/about-claude/pricing',
  // Claude Opus 5.6 and the Fable models are the ones that need 30 days.
  dataUse: {
    training: 'never',
    keptDays: 30,
    keptModels: ['claude-opus-5-6', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5'],
    page: 'https://platform.claude.com/docs/en/manage-claude/api-and-data-retention',
    checked: '2026-12-22'
  },
  options: ['trimToolResults', 'dropStaleReasoning'],
  reasoningScope: 'conversation',
  batchRate: 0.5,
  webSearchPrice: 0.01,
  modelIds: Object.keys(catalogue),
  defaultModel: 'claude-sonnet-5-6',
  smallModels: ['claude-haiku-5-5', 'claude-haiku-4-5'],
  describe: id => describeFrom(catalogue, id),
  price: id => findModel(catalogue, id)?.price ?? null,
  connect: ({ fetchImpl } = {}) => new AnthropicClient(fetchImpl)
};
