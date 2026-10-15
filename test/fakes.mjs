// Minimal stand-ins for the chrome.* objects used by the bridge and the client.

export function fakeEvent() {
  const listeners = [];
  return {
    addListener: (fn) => listeners.push(fn),
    emit: (...args) => listeners.map((fn) => fn(...args)),
    get count() {
      return listeners.length;
    },
  };
}

export function fakePort({ name = 'yhistory', origin } = {}) {
  const port = {
    name,
    sender: { origin },
    sent: [],
    disconnected: false,
    onMessage: fakeEvent(),
    onDisconnect: fakeEvent(),
    postMessage: (msg) => port.sent.push(msg),
    disconnect: () => {
      port.disconnected = true;
    },
  };
  return port;
}

export function fakeChrome() {
  const calls = [];
  const record = (name, result) => (params) => {
    calls.push({ name, params });
    return typeof result === 'function' ? result(params) : Promise.resolve(result);
  };
  return {
    calls,
    history: {
      search: record('history.search', [{ id: '1', url: 'https://example.com/' }]),
      getVisits: record('history.getVisits', [{ visitId: '9' }]),
      deleteAll: record('history.deleteAll', undefined),
      onVisited: fakeEvent(),
      onVisitRemoved: fakeEvent(),
    },
    sessions: {
      getRecentlyClosed: record('sessions.getRecentlyClosed', []),
      getDevices: record('sessions.getDevices', []),
      restore: record('sessions.restore', { tab: {} }),
      onChanged: fakeEvent(),
    },
    tabs: {
      query: record('tabs.query', [{ id: 1, url: 'https://example.com/' }]),
      onCreated: fakeEvent(),
      onUpdated: fakeEvent(),
      onRemoved: fakeEvent(),
      onActivated: fakeEvent(),
      onMoved: fakeEvent(),
    },
    runtime: {
      onMessageExternal: fakeEvent(),
      onConnectExternal: fakeEvent(),
    },
  };
}
