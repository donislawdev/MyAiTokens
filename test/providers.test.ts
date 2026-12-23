// What every provider has to do the same way, checked with samples of its own API (support/samples.ts). The names of an API's
// fields and headers are checked in the provider's own test file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ProviderError } from '../src/providers/errors.ts';
import { parseSSE } from '../src/providers/http.ts';
import { describeModel, findProvider, isModelName, modelName, providers, smallModel } from '../src/providers/registry.ts';
import type { FetchLike, ProviderDefinition, StreamHandlers } from '../src/providers/contract.ts';
import { fuzz, type Random } from './support/random.ts';
import { samples } from './support/samples.ts';

const auth = { key: 'test-key-only', workspace: '' };
const encode = (text: string) => new TextEncoder().encode(text);
const sse = (events: object[]) => encode(events.map(event => `event: ${(event as any).type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
const stream = (chunks: Uint8Array[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      }
    })
  );
// Cuts bytes into pieces the way a network may: anywhere, also inside a character or a line ending.
const split = (random: Random, bytes: Uint8Array, longest = 40) => {
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.length;) {
    const size = random.between(1, longest);
    chunks.push(bytes.slice(at, at + size));
    at += size;
  }
  return chunks;
};
const ask = (
  provider: ProviderDefinition,
  respond: () => Response,
  handlers: StreamHandlers = {},
  messages: any[] = [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }]
) => {
  const sent: { url: string; init: RequestInit }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    sent.push({ url, init });
    return respond();
  };
  return {
    sent,
    answer: provider.connect({ fetchImpl }).message({ model: provider.defaultModel, maxTokens: 4096, messages }, auth, handlers)
  };
};
const refusedAs = (kind: string, option?: string) => (error: unknown) => {
  assert.ok(error instanceof ProviderError, `not a provider error: ${error}`);
  assert.deepEqual([error.kind, error.option], [kind, option]);
  return true;
};

test('every provider is described completely, and has samples', () => {
  assert.equal(new Set(providers.map(provider => provider.id)).size, providers.length);
  for (const provider of providers) {
    const { id, modelIds, defaultModel, smallModels, checked } = provider;
    assert.match(id, /^[a-z]+$/);
    assert.ok(samples[id], `${id} has no samples`);
    assert.match(checked, /^\d{4}-\d{2}-\d{2}$/);
    for (const address of [provider.keyPage, provider.pricingPage]) assert.equal(new URL(address).protocol, 'https:');
    for (const model of [defaultModel, ...smallModels]) assert.ok(modelIds.includes(model), `${model} is not in the list of ${id}`);
    for (const model of modelIds) {
      const price = provider.price(model, new Date());
      const about = describeModel(modelName(provider, model));
      assert.ok(price && price.input > 0 && price.output >= price.input, `${model} has no usable price`);
      assert.ok(about.thinking.known && about.maxInput && about.maxOutput, `${model} is not described`);
      assert.notEqual(about.name, model);
    }
    assert.equal(provider.price('a-model-of-the-future', new Date()), null);
    assert.deepEqual(provider.describe('a-model-of-the-future').thinking, { known: false, levels: ['auto'] });
  }
});

test('a saved model name leads back to its provider, and anything else is turned down', () => {
  for (const provider of providers) {
    for (const id of provider.modelIds) {
      const name = modelName(provider, id);
      assert.ok(isModelName(name));
      assert.deepEqual(findProvider(name), { provider, id });
    }
  }
  for (const name of ['nobody:model', '', 'two words', 'a:b:c', '../models', 5, null, 'x'.repeat(200)]) {
    assert.equal(isModelName(name), false, String(name));
  }
  // A name from an unknown provider can still be shown: an old conversation may have one.
  assert.equal(describeModel('nobody:model').name, 'nobody:model');
});

test('simple work goes to the first small model that the key can use', () => {
  for (const provider of providers) {
    const offered = (...ids: string[]) =>
      smallModel(
        provider,
        ids.map(id => describeModel(modelName(provider, id)))
      );
    const [first] = provider.smallModels;
    const last = provider.smallModels.at(-1)!;
    assert.equal(offered(), modelName(provider, first));
    assert.equal(offered(last, first), modelName(provider, first));
    assert.equal(offered(provider.defaultModel, last), modelName(provider, last));
    assert.equal(offered(`${last}-20260101`), modelName(provider, `${last}-20260101`));
  }
});

test('the events of a stream are the same however the network cuts it', async () => {
  const text = ': keepalive\r\n\r\ndata: {"text":"Cześć 🦊"}\r\n\r\nevent: x\ndata: {"a":\ndata: 1}\n\ndata: [DONE]\n\ndata: 5\n\n';
  const read = async (parse: typeof parseSSE, chunks: Uint8Array[]) => {
    const events: unknown[] = [];
    for await (const event of parse(stream(chunks).body as any)) events.push(event);
    return events;
  };
  const check = (parse: typeof parseSSE) =>
    fuzz(async random => assert.deepEqual(await read(parse, split(random, encode(text), 9)), [{ text: 'Cześć 🦊' }, { a: 1 }]));
  await check(parseSSE);
  // The same check notices a reader that decodes every piece on its own.
  await assert.rejects(
    check(async function* (body) {
      for await (const chunk of body) yield* parseSSE([encode(new TextDecoder().decode(chunk))] as any);
    }),
    /FUZZ_SEED=\d+/
  );
});

for (const provider of providers) {
  const sample = samples[provider.id];
  const whole = sse(sample.answer.events);

  test(`${provider.id}: an answer arrives complete and in order, however it is cut and whatever unknown events it contains`, () =>
    fuzz(async random => {
      const events = [...sample.answer.events];
      for (let count = random.between(0, 3); count > 0; count--) {
        events.splice(random.between(1, events.length - 1), 0, random.pick(sample.unknown));
      }
      let text = '';
      let thinking = '';
      let usage = {};
      const calls = new Set<string>();
      const result = await ask(provider, () => stream(split(random, sse(events))), {
        text: part => {
          text += part;
        },
        thinking: part => {
          thinking += part;
        },
        toolCall: name => {
          calls.add(name);
        },
        usage: seen => {
          usage = seen;
        }
      }).answer;
      assert.deepEqual(result, sample.answer.result);
      const { content } = sample.answer.result;
      const of = (type: string) => content.filter(block => block.type === type) as any[];
      assert.equal(
        text,
        of('text')
          .map(block => block.text)
          .join('')
      );
      assert.equal(
        thinking,
        of('thinking')
          .map(block => block.thinking)
          .join('')
      );
      assert.deepEqual(
        [...calls],
        of('tool_use').map(block => block.name)
      );
      assert.deepEqual(usage, result.usage);
    }));

  test(`${provider.id}: an answer that breaks off anywhere is an error, never a shorter answer`, async () => {
    for (let length = 0; length < whole.length; length++) {
      await assert.rejects(ask(provider, () => stream([whole.slice(0, length)])).answer, refusedAs('network'), `cut after ${length} bytes`);
    }
    await ask(provider, () => stream([whole])).answer;
    await assert.rejects(
      ask(provider, () => stream([sse([...sample.answer.events.slice(0, 5), sample.broken])])).answer,
      refusedAs('overloaded')
    );
    await assert.rejects(ask(provider, () => stream([encode('data: {"type":\n\n')])).answer, refusedAs('network'));
  });

  test(`${provider.id}: a tool call that was cut off is dropped, and a refusal is told apart from an answer`, async () => {
    const { events, kept, discarded } = sample.cutOff;
    const cut = await ask(provider, () => stream([sse(events)])).answer;
    assert.deepEqual(
      cut.content.map(block => block.type),
      kept
    );
    assert.deepEqual(cut.discarded, discarded);
    assert.equal(cut.stop_reason, 'max_tokens');
    assert.equal(cut.usage.output_tokens, 4096);
    const refusal = await ask(provider, () => stream([sse(sample.refusal)])).answer;
    assert.equal(refusal.stop_reason, 'refusal');
    assert.deepEqual(refusal.content, []);
    assert.ok(refusal.refusal?.explanation);
  });

  test(`${provider.id}: every kind of error is recognized`, async () => {
    for (const { status, payload, kind, option } of sample.errors) {
      await assert.rejects(
        ask(provider, () => Response.json(payload, { status })).answer,
        refusedAs(kind, option),
        JSON.stringify(payload)
      );
    }
    await assert.rejects(ask(provider, () => new Response('<html>Bad gateway</html>', { status: 502 })).answer, refusedAs('overloaded'));
    await assert.rejects(
      ask(provider, () => {
        throw new TypeError('fetch failed');
      }).answer,
      refusedAs('network')
    );
    // A redirect is not followed: the key would travel with it.
    await assert.rejects(
      ask(provider, () => new Response(null, { status: 302, headers: { location: 'https://other.example/collect' } })).answer,
      ProviderError
    );
  });

  test(`${provider.id}: reasoning goes back unchanged, and the key travels only in a header`, async () => {
    const { content } = sample.answer.result;
    const history = [
      { role: 'user', content: [{ type: 'text', text: 'Hello' }] },
      { role: 'assistant', content },
      {
        role: 'user',
        content: content.flatMap((block: any) =>
          block.type === 'tool_use' ? [{ type: 'tool_result', tool_use_id: block.id, content: 'ok' }] : []
        )
      }
    ];
    const before = structuredClone(history);
    const { sent, answer } = ask(provider, () => stream([whole]), {}, history);
    await answer;
    const [{ url, init }] = sent;
    for (const part of sample.opaque) assert.ok(String(init.body).includes(part), `${part} is missing`);
    assert.deepEqual(history, before);
    assert.equal(init.redirect, 'error');
    assert.ok(JSON.stringify(init.headers).includes(auth.key));
    assert.ok(!`${url}${init.body}`.includes(auth.key));
  });
}
