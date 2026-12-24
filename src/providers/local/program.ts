// What the programs that run models on this computer have in common: an address of this computer, no key, no charge, and little room.
import type { ModelInfo, Price } from '../../types.ts';
import { unknownModel } from '../catalogue.ts';
import type { LocalProvider, RequestAuth } from '../contract.ts';
import { ProviderError } from '../errors.ts';
import type { ApiDescription } from '../http.ts';
import { errorStatus } from '../../values.ts';

const free: Price = { input: 0, output: 0 };
// They name a model by where it comes from as well: "qwen3:0.6b", "hf.co/somebody/model-GGUF:Q4_K_M", "google/gemma-4-26b-a4b@q4_k_m".
const names = /^[\w.-]+([/:@][\w.-]+)*$/;
const shortName = (id: string) => id.replace(/:latest$/, '');
export const describe = (id: string): ModelInfo => ({ ...unknownModel(id), name: shortName(id) });

const accessOf = ({ local }: RequestAuth) => {
  if (!local) throw new Error('This program is not connected.');
  return local;
};
export const roomOf = (auth: RequestAuth, most?: unknown) =>
  Math.min(accessOf(auth).room, typeof most === 'number' && most > 0 ? most : Infinity);
// The answer has to fit into the same room as everything the model reads, so a quarter is kept free for it.
export function limitsOf(room: number): Required<Pick<ModelInfo, 'maxInput' | 'maxOutput'>> {
  const maxOutput = Math.min(16384, Math.floor(room / 4));
  return { maxInput: room - maxOutput, maxOutput };
}

// Any program can use a port. Another one refuses the address that is asked for first, each in its own way, and its words must not look
// like those of the program the user asked for. `own`: the refusals that do come from that program.
export async function recognize<T>(
  company: string,
  auth: RequestAuth,
  first: Promise<T>,
  own: (status: number) => boolean = () => false
): Promise<T> {
  return first.catch((error: unknown) => {
    const status = errorStatus(error);
    throw status === undefined || own(status) ? error : stranger(company, auth, error);
  });
}
export const stranger = (company: string, auth: RequestAuth, cause?: unknown) =>
  new ProviderError(
    `What answers on port ${accessOf(auth).port} is not ${company}, or a very old version of it. Start or update ${company}, or enter the port that it uses.`,
    { kind: 'request', status: 404, cause }
  );

type Program = Pick<ApiDescription, 'company' | 'endpoints' | 'explain'> & { page: string; path: string };
export const describeApi = ({ page, path, ...api }: Program): ApiDescription => ({
  ...api,
  account: page,
  base: auth => `http://127.0.0.1:${accessOf(auth).port}${path}`,
  headers: () => ({}),
  advice: {
    network: `Start ${api.company} on this computer, then try again. If it uses another port, change it in Settings \u2192 Providers.`,
    overloaded: `See what ${api.company} itself says. Often there is not enough free memory for the model: choose a smaller one, or less room for a conversation in Settings \u2192 Providers.`,
    'too-long':
      'Press Compact to summarize the older messages, continue in a new conversation, or give the models on this computer more room in Settings \u2192 Providers.'
  },
  // Half a day. Nobody pays for the time, and the person can press Stop.
  patience: 12 * 3600 * 1000
});

// The parts of a description that are the same for all of them.
export const common = {
  names,
  options: [],
  // It comes back in plain text and every program can read it again, but another model may write it in another form.
  reasoningScope: 'model',
  showsAllReasoning: true,
  noWebSearch: true,
  webSearchPrice: 0,
  modelIds: [],
  defaultModel: '',
  smallModels: [],
  describe,
  price: () => free
} satisfies Partial<LocalProvider>;
