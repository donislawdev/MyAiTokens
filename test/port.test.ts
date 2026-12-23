// The port of the app: what may stand in .env, and never one that a browser does not open.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import test from 'node:test';
import { listenAnywhere, portsToTry, readPort, refusedByBrowsers } from '../src/server/port.ts';
import { fuzz } from './support/random.ts';

const usual = 3210;

test('a port from .env is used, or the message says what to change', () => {
  for (const empty of [undefined, '', '  ']) assert.equal(readPort(empty, usual), usual);
  assert.equal(readPort(' 8080 ', usual), 8080);
  assert.equal(readPort('65535', usual), 65535);
  for (const wrong of ['0', '65536', '-1', '80.5', '1e3', '0x10', 'abc', '3210;']) {
    assert.throws(() => readPort(wrong, usual), /whole number from 1 to 65535, for example 3210\. Now it is "/);
  }
  assert.throws(() => readPort('6000', usual), /Browsers do not open pages on port 6000/);
});

test('whatever stands in .env, the app gets a port that a browser opens or a short message', () =>
  fuzz(random => {
    const text = random.pick([
      () => String(random.between(-10, 70000)),
      () => String(random.pick([...refusedByBrowsers])),
      () => String.fromCharCode(...Array.from({ length: random.between(0, 90) }, () => random.between(1, 0x2ff)))
    ])();
    let port;
    try {
      port = readPort(text, usual);
    } catch (error) {
      assert.ok(error instanceof Error && error.message.includes('.env') && error.message.length < 220, String(error));
      return;
    }
    assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535 && !refusedByBrowsers.has(port), `${text} gave ${port}`);
  }));

// Node.js follows the same standard as the browsers and refuses these before anything is sent.
test('every port on the list is really refused', async () => {
  for (const port of refusedByBrowsers) {
    await assert.rejects(
      fetch(`http://127.0.0.1:${port}`),
      error => error instanceof Error && error.cause instanceof Error && error.cause.message === 'bad port',
      `port ${port}`
    );
  }
});

test('a free port that a browser does not open is given back, and another one is taken', async () => {
  const offered = [2049, 6000, 50123];
  const closed: number[] = [];
  let now = 0;
  const server = Object.assign(new EventEmitter(), {
    listen() {
      now = offered.shift()!;
      setImmediate(() => {
        server.emit('listening');
      });
    },
    address: () => ({ port: now }),
    close(done: () => void) {
      closed.push(now);
      done();
    }
  });
  assert.equal(await listenAnywhere(server as unknown as Server), 50123);
  assert.deepEqual(closed, [2049, 6000]);
});

test('a port that somebody chose is the only one, and without a choice there are more than one', () => {
  assert.deepEqual(portsToTry('8080', 3210), [8080]);
  const usual = portsToTry(' ', 3210);
  assert.deepEqual([usual[0], usual.length], [3210, 10]);
  assert.ok(usual.every(port => !refusedByBrowsers.has(port)));
  assert.throws(() => portsToTry('6000', 3210), /Browsers do not open pages/);
});
