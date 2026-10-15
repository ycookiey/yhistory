import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import { PORT_NAME, createClient } from '../site/client.js';
import { fakeEvent, fakePort } from './fakes.mjs';

function fakeDoc(visibilityState = 'visible') {
  const listeners = [];
  return {
    visibilityState,
    addEventListener: (type, fn) => type === 'visibilitychange' && listeners.push(fn),
    setVisibility(v) {
      this.visibilityState = v;
      for (const fn of listeners) fn();
    },
  };
}

function fakeRuntime() {
  const runtime = {
    ports: [],
    lastError: undefined,
    connect: (id, info) => {
      const port = fakePort({ name: info.name });
      port.id = id;
      runtime.ports.push(port);
      return port;
    },
  };
  return runtime;
}

// Answers the describe call the client sends right after connecting.
const answerDescribe = (port) => port.onMessage.emit({ id: port.sent[0].id, ok: true, result: { protocol: 1 } });
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('client', () => {
  let runtime;
  let doc;
  let states;
  let events;
  let client;

  beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    runtime = fakeRuntime();
    doc = fakeDoc();
    states = [];
    events = [];
    client = createClient({
      extensionId: 'abc',
      runtime,
      doc,
      onState: (kind) => states.push(kind),
      onEvent: (name, data) => events.push([name, data]),
    });
  });

  it('reports missing when the runtime is unavailable', () => {
    const c = createClient({ extensionId: 'abc', runtime: undefined, doc, onState: (k) => states.push(k) });
    c.connect();
    assert.deepEqual(states, ['missing']);
  });

  it('connects with the shared port name and reports connected after describe', async () => {
    client.connect();
    const [port] = runtime.ports;
    assert.equal(port.id, 'abc');
    assert.equal(port.name, PORT_NAME);
    assert.equal(port.sent[0].method, 'describe');
    answerDescribe(port);
    await flush();
    assert.deepEqual(states, ['connected']);
  });

  it('matches responses to calls by id and forwards events', async () => {
    client.connect();
    const [port] = runtime.ports;
    const a = client.call('history.search', { text: 'a' });
    const b = client.call('history.search', { text: 'b' });
    const [, reqA, reqB] = port.sent;
    port.onMessage.emit({ id: reqB.id, ok: true, result: 'B' });
    port.onMessage.emit({ id: reqA.id, ok: false, error: { code: 'call_failed', message: 'boom' } });
    assert.equal(await b, 'B');
    await assert.rejects(a, (e) => e.code === 'call_failed' && e.message === 'boom');
    port.onMessage.emit({ event: 'history.onVisited', data: { id: '1' } });
    assert.deepEqual(events, [['history.onVisited', { id: '1' }]]);
  });

  it('pings while visible and stops when hidden', async () => {
    client.connect();
    const [port] = runtime.ports;
    answerDescribe(port);
    await flush();
    mock.timers.tick(20_000);
    assert.equal(port.sent.at(-1).method, 'ping');
    const count = port.sent.length;
    doc.setVisibility('hidden');
    mock.timers.tick(60_000);
    assert.equal(port.sent.length, count);
  });

  it('rejects pending calls and reconnects after a disconnect', async () => {
    client.connect();
    const [first] = runtime.ports;
    answerDescribe(first);
    await flush();
    const pending = client.call('history.search', {});
    first.onDisconnect.emit();
    await assert.rejects(pending, /disconnected/);
    assert.equal(client.connected(), false);
    assert.deepEqual(states, ['connected', 'disconnected']);
    mock.timers.tick(1_000);
    assert.equal(runtime.ports.length, 2);
    answerDescribe(runtime.ports[1]);
    await flush();
    assert.deepEqual(states, ['connected', 'disconnected', 'connected']);
  });

  it('waits for the page to become visible before reconnecting', () => {
    client.connect();
    doc.setVisibility('hidden');
    runtime.ports[0].onDisconnect.emit();
    mock.timers.tick(60_000);
    assert.equal(runtime.ports.length, 1);
    doc.setVisibility('visible');
    assert.equal(runtime.ports.length, 2);
  });

  it('backs off between failed attempts', () => {
    client.connect();
    runtime.ports[0].onDisconnect.emit();
    mock.timers.tick(1_000);
    assert.equal(runtime.ports.length, 2);
    runtime.ports[1].onDisconnect.emit();
    mock.timers.tick(1_000);
    assert.equal(runtime.ports.length, 2);
    mock.timers.tick(1_000);
    assert.equal(runtime.ports.length, 3);
  });

  it('times out calls that never get an answer', async () => {
    client.connect();
    const call = client.call('history.search', {});
    mock.timers.tick(15_000);
    await assert.rejects(call, /timeout/);
  });
});
