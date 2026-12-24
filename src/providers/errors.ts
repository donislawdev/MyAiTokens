// An error of a provider, with what it means. The meaning is decided where the answer is read, so the rest of the app looks at
// `kind` and never at an API's wording.
import type { RequestOption } from './contract.ts';

export type ErrorKind =
  | 'key' // the key is wrong, or may not do this
  | 'credit' // the account has no money, or reached a limit set at the provider
  | 'rate' // too many requests in a short time
  | 'overloaded' // the provider has a problem, and the same request can work later
  | 'too-long' // the conversation does not fit into the model
  | 'reasoning' // saved reasoning no longer fits the conversation
  | 'option' // the API does not know an optional part of the request, named in `option`
  | 'network' // no answer, or one that broke off
  | 'request'; // anything else the provider refused

export class ProviderError extends Error {
  readonly kind: ErrorKind;
  // The HTTP status, when the API refused the request. Then nothing was generated, so nothing was billed.
  readonly status?: number;
  // Certain also without an answer of the API: it broke off before anything was ordered.
  readonly unbilled: boolean;
  readonly option?: RequestOption;
  constructor(message: string, about: { kind: ErrorKind; status?: number; unbilled?: boolean; option?: RequestOption; cause?: unknown }) {
    super(message, { cause: about.cause });
    this.name = 'ProviderError';
    this.kind = about.kind;
    this.status = about.status;
    this.unbilled = about.unbilled ?? (about.status ?? 0) >= 400;
    this.option = about.option;
  }
}
export const errorKind = (error: unknown): ErrorKind | undefined => (error instanceof ProviderError ? error.kind : undefined);
