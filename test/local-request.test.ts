// The connection to a program on this computer, over a real one.
import assert from 'node:assert/strict';
import test from 'node:test';
import { askHere } from '../src/providers/local/request.ts';
import { program } from './support/local-program.ts';

test('nothing outside this computer is asked, and a redirect is not followed', async t => {
  await assert.rejects(askHere('http://192.0.2.1:11434/api/tags', {}), /Only a program on this computer/);
  await assert.rejects(askHere('http://localhost.example/api/tags', {}), /Only a program on this computer/);
  const { port, asked } = await program(t, (_path, _body, response) => {
    response.writeHead(302, { location: 'http://192.0.2.1/' });
    return {};
  });
  await assert.rejects(askHere(`http://127.0.0.1:${port}/api/tags`, {}), /status 302/);
  assert.equal(asked.length, 1);
});

test('a request that is stopped ends with the reason of whoever stopped it, before the answer and in the middle of it', async t => {
  const reason = new Error('Stopped by the user.');
  for (const begun of [false, true]) {
    const closed = Promise.withResolvers<void>();
    const { port } = await program(t, (_path, _body, response) => {
      response.on('close', closed.resolve);
      if (begun) response.write('The first words');
      setTimeout(() => stop.abort(reason), 20);
    });
    const stop = new AbortController();
    await assert.rejects(async () => (await askHere(`http://127.0.0.1:${port}/api/chat`, { signal: stop.signal })).text(), reason);
    await closed.promise;
    await assert.rejects(askHere(`http://127.0.0.1:${port}/api/chat`, { signal: stop.signal }), reason);
  }
});
