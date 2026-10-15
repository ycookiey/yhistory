import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PORT_NAME, createBridge, originMatches } from '../extension/bridge.js';
import { fakeChrome, fakePort } from './fakes.mjs';

const ALLOWED = 'https://history.example.com';
const PATTERNS = [`${ALLOWED}/*`];

const setup = () => {
  const api = fakeChrome();
  const bridge = createBridge({ api, patterns: PATTERNS, version: '1.2.3' });
  bridge.install();
  return { api, bridge };
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('originMatches', () => {
  const cases = [
    ['https://history.example.com/*', 'https://history.example.com', true],
    ['https://history.example.com/*', 'https://history.example.com:8443', true],
    ['https://history.example.com/*', 'http://history.example.com', false],
    ['https://history.example.com/*', 'https://history.example.com.evil.test', false],
    ['https://history.example.com/*', 'https://evil.history.example.com', false],
    ['https://history.example.com/*', 'https://example.com', false],
    ['https://history.example.com/*', 'null', false],
    ['https://history.example.com/*', undefined, false],
    ['https://history.example.com/*', 'https://history.example.com/path', false],
    ['http://localhost:8790/*', 'http://localhost:8790', true],
    ['http://localhost:8790/*', 'http://localhost:8765', false],
    ['http://localhost:8790/*', 'http://127.0.0.1:8790', false],
    ['http://localhost/*', 'http://localhost:1234', true],
    ['https://*.example.com/*', 'https://example.com', true],
    ['https://*.example.com/*', 'https://a.b.example.com', true],
    ['https://*.example.com/*', 'https://badexample.com', false],
    ['*://example.com/*', 'http://example.com', true],
    ['*://example.com/*', 'ftp://example.com', false],
    ['https://example.com:443/*', 'https://example.com', true],
    ['not a pattern', 'https://example.com', false],
  ];
  for (const [pattern, origin, expected] of cases) {
    it(`${pattern} vs ${origin} -> ${expected}`, () => assert.equal(originMatches(pattern, origin), expected));
  }
});

describe('handle', () => {
  it('describes the protocol, methods and events', async () => {
    const { bridge } = setup();
    const res = await bridge.handle({ method: 'describe' });
    assert.deepEqual(res, {
      ok: true,
      result: {
        protocol: 1,
        version: '1.2.3',
        methods: [
          'describe',
          'ping',
          'history.search',
          'history.getVisits',
          'sessions.getRecentlyClosed',
          'sessions.getDevices',
          'sessions.restore',
          'tabs.query',
        ],
        events: [
          'history.onVisited',
          'history.onVisitRemoved',
          'sessions.onChanged',
          'tabs.onCreated',
          'tabs.onUpdated',
          'tabs.onRemoved',
          'tabs.onActivated',
          'tabs.onMoved',
        ],
      },
    });
  });

  it('passes params through unchanged and returns the raw result', async () => {
    const { api, bridge } = setup();
    const params = { text: 'x', startTime: 0, maxResults: 5, future: true };
    const res = await bridge.handle({ method: 'history.search', params });
    assert.deepEqual(res, { ok: true, result: [{ id: '1', url: 'https://example.com/' }] });
    assert.equal(api.calls.length, 1);
    assert.equal(api.calls[0].params, params);
  });

  it('queries all tabs when no filter is given', async () => {
    const { api, bridge } = setup();
    const res = await bridge.handle({ method: 'tabs.query' });
    assert.deepEqual(res, { ok: true, result: [{ id: 1, url: 'https://example.com/' }] });
    assert.deepEqual(api.calls, [{ name: 'tabs.query', params: {} }]);
  });

  it('restores by session id', async () => {
    const { api, bridge } = setup();
    await bridge.handle({ method: 'sessions.restore', params: { sessionId: 's1' } });
    assert.deepEqual(api.calls, [{ name: 'sessions.restore', params: 's1' }]);
  });

  for (const method of ['history.deleteAll', 'history.deleteUrl', 'history.addUrl', 'toString', '__proto__', 'constructor']) {
    it(`refuses ${method}`, async () => {
      const { api, bridge } = setup();
      const res = await bridge.handle({ method });
      assert.deepEqual(res, { ok: false, error: { code: 'unknown_method', message: method } });
      assert.equal(api.calls.length, 0);
    });
  }

  for (const msg of [null, 'describe', {}, { method: 1 }]) {
    it(`rejects malformed message ${JSON.stringify(msg)}`, async () => {
      const { bridge } = setup();
      assert.equal((await bridge.handle(msg)).error.code, 'bad_request');
    });
  }

  it('reports API failures', async () => {
    const { api, bridge } = setup();
    api.history.getVisits = () => Promise.reject(new Error('Invalid url'));
    const fresh = createBridge({ api, patterns: PATTERNS, version: '1' });
    assert.deepEqual(await fresh.handle({ method: 'history.getVisits', params: {} }), {
      ok: false,
      error: { code: 'call_failed', message: 'Invalid url' },
    });
  });
});

describe('one-off messages', () => {
  it('answers an allowed origin', async () => {
    const { api } = setup();
    const responses = [];
    const [keepOpen] = api.runtime.onMessageExternal.emit({ method: 'ping' }, { origin: ALLOWED }, (r) => responses.push(r));
    assert.equal(keepOpen, true);
    await flush();
    assert.equal(responses.length, 1);
    assert.equal(responses[0].ok, true);
  });

  it('ignores other origins without calling the API', async () => {
    const { api } = setup();
    const responses = [];
    const [keepOpen] = api.runtime.onMessageExternal.emit(
      { method: 'history.search', params: {} },
      { origin: 'https://evil.test' },
      (r) => responses.push(r),
    );
    assert.equal(keepOpen, false);
    await flush();
    assert.deepEqual(responses, []);
    assert.equal(api.calls.length, 0);
  });
});

describe('ports', () => {
  it('disconnects ports from other origins', () => {
    const { api, bridge } = setup();
    const port = fakePort({ origin: 'https://evil.test' });
    api.runtime.onConnectExternal.emit(port);
    assert.equal(port.disconnected, true);
    assert.equal(bridge.ports.size, 0);
    assert.equal(port.onMessage.count, 0);
  });

  it('disconnects ports with another name', () => {
    const { api, bridge } = setup();
    const port = fakePort({ name: 'other', origin: ALLOWED });
    api.runtime.onConnectExternal.emit(port);
    assert.equal(port.disconnected, true);
    assert.equal(bridge.ports.size, 0);
  });

  it('answers calls with the request id and forwards events', async () => {
    const { api, bridge } = setup();
    const port = fakePort({ name: PORT_NAME, origin: ALLOWED });
    api.runtime.onConnectExternal.emit(port);
    assert.equal(bridge.ports.size, 1);

    port.onMessage.emit({ id: 7, method: 'history.getVisits', params: { url: 'https://example.com/' } });
    await flush();
    assert.deepEqual(port.sent, [{ id: 7, ok: true, result: [{ visitId: '9' }] }]);

    api.history.onVisited.emit({ id: '2', url: 'https://example.org/' });
    api.history.onVisitRemoved.emit({ allHistory: false, urls: ['https://example.org/'] });
    api.sessions.onChanged.emit();
    api.tabs.onUpdated.emit(5, { title: 'New' }, { id: 5, title: 'New' });
    assert.deepEqual(port.sent.slice(1), [
      { event: 'history.onVisited', data: { id: '2', url: 'https://example.org/' }, args: [{ id: '2', url: 'https://example.org/' }] },
      {
        event: 'history.onVisitRemoved',
        data: { allHistory: false, urls: ['https://example.org/'] },
        args: [{ allHistory: false, urls: ['https://example.org/'] }],
      },
      { event: 'sessions.onChanged', data: undefined, args: [] },
      { event: 'tabs.onUpdated', data: 5, args: [5, { title: 'New' }, { id: 5, title: 'New' }] },
    ]);
  });

  it('stops sending to a port after it disconnects', () => {
    const { api, bridge } = setup();
    const port = fakePort({ origin: ALLOWED });
    api.runtime.onConnectExternal.emit(port);
    port.onDisconnect.emit();
    assert.equal(bridge.ports.size, 0);
    api.history.onVisited.emit({ id: '3' });
    assert.deepEqual(port.sent, []);
  });

  it('drops a port whose postMessage throws', () => {
    const { api, bridge } = setup();
    const port = fakePort({ origin: ALLOWED });
    port.postMessage = () => {
      throw new Error('closed');
    };
    api.runtime.onConnectExternal.emit(port);
    api.history.onVisited.emit({ id: '4' });
    assert.equal(bridge.ports.size, 0);
  });
});
