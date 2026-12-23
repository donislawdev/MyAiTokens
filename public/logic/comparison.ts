// Which models are worth comparing: the newest of each family, and those that did the work.
import type { AppSummary, Comparison } from '../../src/page-data.ts';
import { modelGroups, modelInfo, providerOf } from './models.ts';

export interface Compared {
  id: string;
  name: string;
  cost: number;
  change: number;
  used: boolean;
  ready: boolean;
}
// "Claude Opus 5.6" and "Claude Opus 5.5" are one family.
const family = (name: string) => name.replace(/[\d.]+/g, '').toLowerCase();

export function comparedModels(app: AppSummary, { paid, used, costs }: Comparison): Compared[] {
  // The prices are listed with the newest model first. One that is not among them is newer than this version of the app. The lists of the
  // providers have an order of their own, and names with a date: "claude-haiku-4-5-20251001".
  const order = Object.keys(app.prices);
  const age = (id: string) => order.indexOf(id.replace(/-\d{8}$/, ''));
  const newest = modelGroups(app, { all: true }).flatMap(({ models }) => {
    const seen = new Set<string>();
    return models
      .toSorted((a, b) => age(a.id) - age(b.id))
      .filter(({ id, name }) => Object.hasOwn(costs, id) && !seen.has(family(name)) && seen.add(family(name)))
      .map(({ id }) => id);
  });
  return [...new Set([...newest, ...used.filter(id => Object.hasOwn(costs, id))])]
    .map(id => ({
      id,
      name: modelInfo(app, id).name,
      cost: costs[id],
      change: paid > 0 ? costs[id] / paid - 1 : 0,
      used: used.includes(id),
      ready: !!providerOf(app, id)?.configured
    }))
    .sort((a, b) => a.cost - b.cost);
}
