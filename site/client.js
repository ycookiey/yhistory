// Connection to the yhistory extension over a long-lived port.
// The extension's service worker stops after ~30 s without activity, which drops the port.
// While the page is visible we ping to keep it alive; otherwise we let it stop and reconnect on return.

export const PORT_NAME = 'yhistory';
const PING_MS = 20_000;
const CALL_TIMEOUT_MS = 15_000;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

export function createClient({ extensionId, onEvent, onState, runtime = globalThis.chrome?.runtime, doc = globalThis.document }) {
  let port = null;
  let nextId = 1;
  let retries = 0;
  let retryTimer = null;
  let pingTimer = null;
  const pending = new Map();

  const visible = () => doc.visibilityState === 'visible';

  const stopPing = () => {
    clearInterval(pingTimer);
    pingTimer = null;
  };
  const startPing = () => {
    stopPing();
    if (visible()) pingTimer = setInterval(() => call('ping').catch(() => {}), PING_MS);
  };

  function scheduleRetry() {
    clearTimeout(retryTimer);
    if (!visible()) return;
    retryTimer = setTimeout(connect, RETRY_MS[Math.min(retries++, RETRY_MS.length - 1)]);
  }

  function rejectPending(reason) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
  }

  function connect() {
    clearTimeout(retryTimer);
    if (port) return;
    if (!extensionId || typeof runtime?.connect !== 'function') {
      onState?.('missing');
      return;
    }
    let p;
    try {
      p = runtime.connect(extensionId, { name: PORT_NAME });
    } catch (e) {
      onState?.('disconnected', String(e?.message ?? e));
      scheduleRetry();
      return;
    }
    port = p;
    p.onMessage.addListener((msg) => {
      if (msg?.event) {
        onEvent?.(msg.event, msg.data, msg.args);
        return;
      }
      const entry = pending.get(msg?.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(Object.assign(new Error(msg.error?.message ?? msg.error?.code), { code: msg.error?.code }));
    });
    p.onDisconnect.addListener(() => {
      const reason = runtime.lastError?.message;
      if (port !== p) return;
      port = null;
      stopPing();
      rejectPending('disconnected');
      onState?.('disconnected', reason);
      scheduleRetry();
    });
    call('describe').then(
      (info) => {
        retries = 0;
        startPing();
        onState?.('connected', info);
      },
      () => {},
    );
  }

  function call(method, params) {
    if (!port) return Promise.reject(new Error('not_connected'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('timeout'));
      }, CALL_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      try {
        port.postMessage({ id, method, params });
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(e);
      }
    });
  }

  doc.addEventListener('visibilitychange', () => {
    if (!visible()) {
      stopPing();
      return;
    }
    if (port) startPing();
    else {
      retries = 0;
      connect();
    }
  });

  return { connect, call, connected: () => port !== null };
}
