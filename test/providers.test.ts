// What every provider has to do the same way, checked with samples of its own API (support/samples.ts). The names of an API's
// fields and headers are checked in the provider's own test file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ProviderError } from '../src/providers/errors.ts';
import { parseLines, parseSSE, type ParseStream } from '../src/providers/http.ts';
import {
  describeModel,
  findProvider,
  helperFor,
  isModelName,
  localProviders,
  modelName,
  onlineProviders,
  providers,
  smallModel
} from '../src/providers/registry.ts';
import type { FetchLike, ProviderDefinition, StreamHandlers } from '../src/providers/contract.ts';
import { fuzz, type Random } from './support/random.ts';
import { allSamples as samples } from './support/local-samples.ts';

const auth = { key: 'test-key-only', workspace: '' };
const localAuth = { key: '', workspace: '', local: { port: 4321, room: 32768 } };
const encode = (text: string) => new TextEncoder().encode(text);
const sse = (events: object[]) => encode(events.map(event => `event: ${(event as any).type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
const lines = (events: object[]) => encode(events.map(event => `${JSON.stringify(event)}\n`).join(''));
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
    const about = samples[provider.id].before?.[new URL(url).pathname];
    return about ? Response.json(about) : respond();
  };
  return {
    sent,
    answer: provider
      .connect({ fetchImpl })
      .message({ model: provider.defaultModel || 'a-model', maxTokens: 4096, messages }, provider.local ? localAuth : auth, handlers)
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
    const pages = provider.local ? [provider.local.page, provider.local.models] : [provider.keyPage, provider.pricingPage];
    for (const address of pages) assert.equal(new URL(address).protocol, 'https:');
    if (provider.local) continue;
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

test('a model on this computer costs nothing, and its helpers stay on this computer as well', () => {
  const own = ['qwen3:0.6b', 'hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M', 'google/gemma-4-26b-a4b@q4_k_m'];
  const [cloud] = onlineProviders;
  for (const provider of localProviders) {
    assert.deepEqual([provider.modelIds, provider.defaultModel, provider.noWebSearch], [[], '', true]);
    assert.ok(provider.local.port > 1023 && provider.local.port < 65536);
    for (const id of own) {
      const name = modelName(provider, id);
      assert.ok(isModelName(name), name);
      assert.deepEqual(findProvider(name), { provider, id });
      assert.deepEqual(provider.price(id, new Date()), { input: 0, output: 0 });
      assert.equal(helperFor(name, cloud.defaultModel), '');
      assert.equal(helperFor(name, `${provider.id}:other`), `${provider.id}:other`);
      assert.equal(helperFor(cloud.defaultModel, name), name);
    }
    for (const id of ['', ':', '/etc', 'a//b', 'a b', 'a\nb', '<b>', `a${'/b'.repeat(200)}`])
      assert.equal(isModelName(`${provider.id}:${id}`), false, id);
    assert.equal(smallModel(provider, [describeModel(modelName(provider, own[0]))]), '');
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
  for (const provider of onlineProviders) {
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
  const read = async (parse: ParseStream, chunks: Uint8Array[]) => {
    const events: unknown[] = [];
    for await (const event of parse(stream(chunks).body as any)) events.push(event);
    return events;
  };
  const check = (parse: ParseStream, sent = text) =>
    fuzz(async random => assert.deepEqual(await read(parse, split(random, encode(sent), 9)), [{ text: 'Cześć 🦊' }, { a: 1 }]));
  await check(parseSSE);
  await check(parseLines, '{"text":"Cześć 🦊"}\r\n\n5\n{"a":1}\n{"cut":');
  // The last line may have no end of its own.
  await check(parseLines, '{"text":"Cześć 🦊"}\n{"a":1}');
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
  const written = sample.lines ? lines : sse;
  const whole = written(sample.answer.events);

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
      const result = await ask(provider, () => stream(split(random, written(events))), {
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
    // Of an answer in lines, the end of the last line says nothing new.
    const needed = whole.length - (sample.lines ? 1 : 0);
    for (let length = 0; length < needed; length++) {
      await assert.rejects(ask(provider, () => stream([whole.slice(0, length)])).answer, refusedAs('network'), `cut after ${length} bytes`);
    }
    await ask(provider, () => stream([whole.slice(0, needed)])).answer;
    await assert.rejects(
      ask(provider, () => stream([written([...sample.answer.events.slice(0, 5), sample.broken])])).answer,
      refusedAs('overloaded')
    );
    await assert.rejects(ask(provider, () => stream([encode('data: {"type":\n\n')])).answer, refusedAs('network'));
  });

  test(`${provider.id}: a tool call that was cut off is dropped, and a refusal is told apart from an answer`, async () => {
    const { events, kept, discarded } = sample.cutOff;
    const cut = await ask(provider, () => stream([written(events)])).answer;
    assert.deepEqual(
      cut.content.map(block => block.type),
      kept
    );
    assert.deepEqual(cut.discarded, discarded);
    assert.equal(cut.stop_reason, 'max_tokens');
    assert.equal(cut.usage.output_tokens, 4096);
    if (!sample.refusal) return;
    const refusal = await ask(provider, () => stream([written(sample.refusal!)])).answer;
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
    const { url, init } = sent.at(-1)!;
    for (const part of sample.opaque) assert.ok(String(init.body).includes(part), `${part} is missing`);
    assert.deepEqual(history, before);
    assert.equal(init.redirect, 'error');
    if (provider.local) {
      for (const { url: address } of sent) assert.equal(new URL(address).host, '127.0.0.1:4321');
      return;
    }
    assert.ok(JSON.stringify(init.headers).includes(auth.key));
    assert.ok(!`${url}${init.body}`.includes(auth.key));
  });
}
