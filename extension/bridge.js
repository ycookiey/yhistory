// Bridge between allowed web pages and the browser's history/sessions APIs.
// Kept generic on purpose: results are passed through unmodified so that UI changes
// never require editing (and reloading) the extension.

export const PROTOCOL = 1;
export const PORT_NAME = 'yhistory';

export const methodTable = (api) => ({
  'history.search': (params) => api.history.search(params),
  'history.getVisits': (params) => api.history.getVisits(params),
  'sessions.getRecentlyClosed': (params) => api.sessions.getRecentlyClosed(params),
  'sessions.getDevices': (params) => api.sessions.getDevices(params),
  'sessions.restore': (params) => api.sessions.restore(params?.sessionId),
  'tabs.query': (params) => api.tabs.query(params ?? {}),
});

export const eventTable = (api) => ({
  'history.onVisited': api.history.onVisited,
  'history.onVisitRemoved': api.history.onVisitRemoved,
  'sessions.onChanged': api.sessions.onChanged,
  'tabs.onCreated': api.tabs.onCreated,
  'tabs.onUpdated': api.tabs.onUpdated,
  'tabs.onRemoved': api.tabs.onRemoved,
  'tabs.onActivated': api.tabs.onActivated,
  'tabs.onMoved': api.tabs.onMoved,
});

const PATTERN_RE = /^(\*|https?):\/\/(\*|(?:\*\.)?[^/:*]+)(?::(\d+|\*))?\//;
const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' };

// Matches an origin against a match pattern (https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns).
// Only the scheme, host and port are compared; the path part of the pattern is ignored.
export function originMatches(pattern, origin) {
  const m = PATTERN_RE.exec(pattern);
  if (!m || typeof origin !== 'string') return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  const [, scheme, host, port] = m;
  if (scheme === '*' ? !(url.protocol in DEFAULT_PORTS) : url.protocol !== `${scheme}:`) return false;
  if (host.startsWith('*.')) {
    const base = host.slice(2);
    if (url.hostname !== base && !url.hostname.endsWith(`.${base}`)) return false;
  } else if (host !== '*' && url.hostname !== host) {
    return false;
  }
  if (port && port !== '*' && (url.port || DEFAULT_PORTS[url.protocol]) !== port) return false;
  return true;
}

export const isAllowed = (patterns, origin) => patterns.some((p) => originMatches(p, origin));

const ok = (result) => ({ ok: true, result });
const fail = (code, message) => ({ ok: false, error: { code, message } });

export function createBridge({ api, patterns, version }) {
  const methods = methodTable(api);
  const events = eventTable(api);
  const ports = new Set();

  const describe = () => ({
    protocol: PROTOCOL,
    version,
    methods: ['describe', 'ping', ...Object.keys(methods)],
    events: Object.keys(events),
  });

  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
      return fail('bad_request', 'method must be a string');
    }
    if (msg.method === 'describe') return ok(describe());
    if (msg.method === 'ping') return ok({ now: Date.now() });
    if (!Object.hasOwn(methods, msg.method)) return fail('unknown_method', msg.method);
    try {
      return ok(await methods[msg.method](msg.params));
    } catch (e) {
      return fail('call_failed', String(e?.message ?? e));
    }
  }

  const post = (port, message) => {
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  };

  // Listeners must be registered synchronously at service worker startup.
  function install() {
    api.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
      if (!isAllowed(patterns, sender?.origin)) return false;
      handle(msg).then(sendResponse);
      return true;
    });

    api.runtime.onConnectExternal.addListener((port) => {
      if (port.name !== PORT_NAME || !isAllowed(patterns, port.sender?.origin)) {
        port.disconnect();
        return;
      }
      ports.add(port);
      port.onDisconnect.addListener(() => ports.delete(port));
      port.onMessage.addListener((msg) => {
        handle(msg).then((res) => post(port, { id: msg?.id, ...res }));
      });
    });

    // `data` is the first listener argument; `args` carries all of them (tabs events pass several).
    for (const [name, event] of Object.entries(events)) {
      event.addListener((...args) => {
        for (const port of ports) post(port, { event: name, data: args[0], args });
      });
    }
  }

  return { handle, install, ports };
}
