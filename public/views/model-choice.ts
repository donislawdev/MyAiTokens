// The models and the levels of thinking as entries of a list. The message box and the settings offer the same ones.
import { page } from '../core/page.ts';
import { isFree, modelGroups, modelInfo, priceOf, providerOf, thinkingOf } from '../logic/models.ts';
import { askText } from '../parts/dialog.ts';
import type { Choice } from '../parts/menu.ts';
import { compact, t, wholeMoney } from '../texts/index.ts';
import type { ProviderSummary } from '../../src/page-data.ts';
import type { ThinkingLevel } from '../../src/types.ts';

export const priceText = (model: string) => {
  const price = priceOf(page.app, model);
  if (!price) return t('model.priceUnknown');
  return isFree(price) ? t('model.free') : t('model.price', { input: wholeMoney(price.input), output: wholeMoney(price.output) });
};
// What the prices in a list are for, unless no model in it has one.
export function priceNote(groups: { choices: Choice<string>[] }[]): string | undefined {
  const prices = groups.flatMap(({ choices }) => choices.map(({ value }) => priceOf(page.app, value)));
  return prices.some(price => price && !isFree(price)) ? t('model.priceNote') : undefined;
}
function groupName({ assistant, configured, local }: ProviderSummary): string {
  if (configured) return assistant;
  return `${assistant} (${t(local ? 'model.notConnected' : 'model.noKey')})`;
}
export function modelChoices({ also = '', all = false } = {}): { label: string; choices: Choice<string>[] }[] {
  return modelGroups(page.app, { also, all }).map(({ provider, models }) => ({
    label: groupName(provider),
    choices: models.map(({ id, name, maxInput, tools }) => ({
      value: id,
      label: name,
      side: priceText(id),
      more: [maxInput && t('model.context', { tokens: compact(maxInput) }), tools === false && t('model.chatOnly')]
        .filter(Boolean)
        .join(' · ')
    }))
  }));
}
// A model that no list has: the user knows its ID from the provider.
export async function askModel(): Promise<string | null> {
  const [first] = page.app.providers;
  const example = page.app.catalogue.find(model => model.id.includes(':'))?.id ?? '';
  return askText({
    title: t('models.other'),
    label: t('models.otherId'),
    hint: t('models.otherIdHint', { company: first.company, example }),
    yes: t('models.use'),
    maxLength: 150,
    check: value => (/^\S+$/.test(value) && providerOf(page.app, value) ? null : t('settings.errorModel'))
  });
}

export const thinkingName = (model: string, chosen: ThinkingLevel) => {
  const { level, usual } = thinkingOf(page.app, model, chosen);
  return level === 'auto' && usual ? t('thinking.autoIs', { level: t(`thinking.${usual}`) }) : t(`thinking.${level}`);
};
export const thinkingChoices = (model: string): Choice<ThinkingLevel>[] =>
  thinkingOf(page.app, model, 'auto').levels.map(level => ({
    value: level,
    label: thinkingName(model, level),
    more: t(`thinking.about.${level}`)
  }));
export function thinkingNote(model: string): string {
  const { note } = thinkingOf(page.app, model, 'auto');
  return note ? t(`thinking.${note}`) : '';
}
export const modelLabel = (id: string) => modelInfo(page.app, id).name;
