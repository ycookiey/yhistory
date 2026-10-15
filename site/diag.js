// Checks browser behavior the site depends on and writes the results to an on-page log:
// favicon access, recently closed tabs, service worker idle disconnects with and without ping,
// and whether live events match what a later search returns.
import { PORT_NAME } from './client.js';
import { extensionId, faviconUrl } from './config.js';

const NO_PING_LIMIT_MS = 6 * 60_000;
const PING_PHASE_MS = 2 * 60_000;
const PING_MS = 20_000;
const FAVICON_PAGES = ['https://www.google.com/', 'https://github.com/', 'https://developer.chrome.com/'];

const logEl = document.getElementById('log');
const t0 = Date.now();
const stamp = () => `${new Date().toLocaleTimeString('ja-JP')} +${Math.round((Date.now() - t0) / 1000)}s`;
const log = (text) => {
  logEl.textContent += `${stamp()} ${text}\n`;
};

document.getElementById('copy').addEventListener('click', () => navigator.clipboard.writeText(logEl.textContent));
document.addEventListener('visibilitychange', () => log(`visibility: ${document.visibilityState}`));

const runtime = globalThis.chrome?.runtime;
const extId = extensionId();

log(`origin: ${location.origin}`);
log(`search: ${location.search || '(none)'} hash: ${location.hash || '(none)'}`);
log(`extension id: ${extId ?? '(unknown origin)'}`);
log(`UA: ${navigator.userAgent}`);

// Opens a port and returns a small RPC wrapper around it.
function openPort(onEvent, onDisconnect) {
  const port = runtime.connect(extId, { name: PORT_NAME });
  const pending = new Map();
  let nextId = 1;
  port.onMessage.addListener((msg) => {
    if (msg?.event) return onEvent(msg.event, msg.data);
    const resolve = pending.get(msg?.id);
    pending.delete(msg?.id);
    resolve?.(msg);
  });
  port.onDisconnect.addListener(() => onDisconnect(runtime.lastError?.message));
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      port.postMessage({ id, method, params });
    });
  return { port, call };
}

function checkFavicons() {
  const box = document.getElementById('favicons');
  for (const page of FAVICON_PAGES) {
    const img = new Image();
    img.alt = '';
    img.addEventListener('load', () => log(`favicon ok: ${page} (${img.naturalWidth}x${img.naturalHeight})`));
    img.addEventListener('error', () => log(`favicon error: ${page}`));
    img.src = faviconUrl(extId, page);
    box.append(img);
  }
}

// Visits seen as live events, keyed by URL, per phase.
const seen = new Map();
const onEvent = (phase) => (name, data) => {
  if (name === 'history.onVisited') {
    seen.set(data.url, phase);
    log(`[${phase}] event onVisited: ${data.url} title=${JSON.stringify(data.title ?? '')}`);
  } else {
    log(`[${phase}] event ${name}: ${JSON.stringify(data ?? null)}`);
  }
};

async function compareWithSearch(call, phase, since) {
  const res = await call('history.search', { text: '', startTime: since, maxResults: 1000 });
  const urls = (res.result ?? []).map((i) => i.url).filter((u) => !u.startsWith(location.origin));
  const missed = urls.filter((u) => !seen.has(u));
  log(`[${phase}] search since phase start: ${urls.length} pages, not seen as events: ${missed.length}`);
  for (const u of missed.slice(0, 10)) log(`[${phase}]   missed: ${u}`);
}

function waitDisconnect(limitMs) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let conn;
    const timer = setTimeout(() => resolve({ conn, disconnected: false, after: Date.now() - startedAt }), limitMs);
    conn = openPort(onEvent('no-ping'), (reason) => {
      clearTimeout(timer);
      resolve({ conn, disconnected: true, after: Date.now() - startedAt, reason });
    });
  });
}

async function run() {
  if (typeof runtime?.connect !== 'function' || !extId) {
    log('chrome.runtime.connect is unavailable: extension missing or origin not allowed');
    return;
  }
  checkFavicons();

  const probe = openPort(onEvent('setup'), (reason) => log(`setup port disconnected: ${reason ?? '(no reason)'}`));
  const describe = await probe.call('describe');
  log(`describe: ${JSON.stringify(describe)}`);
  const closed = await probe.call('sessions.getRecentlyClosed', {});
  log(`sessions.getRecentlyClosed: ok=${closed.ok} count=${closed.result?.length} first=${JSON.stringify((closed.result ?? []).slice(0, 2).map((s) => s.tab?.title ?? `window(${s.window?.tabs?.length})`))}`);
  const devices = await probe.call('sessions.getDevices', {});
  log(`sessions.getDevices: ok=${devices.ok} count=${devices.result?.length}`);
  const unknown = await probe.call('history.deleteAll');
  log(`history.deleteAll (must be refused): ${JSON.stringify(unknown)}`);
  probe.port.disconnect();

  log(`phase no-ping: open a port without ping and wait up to ${NO_PING_LIMIT_MS / 60_000} min for the service worker to drop it`);
  const phase1Start = Date.now();
  const r1 = await waitDisconnect(NO_PING_LIMIT_MS);
  log(r1.disconnected
    ? `phase no-ping: disconnected after ${Math.round(r1.after / 1000)}s: ${r1.reason ?? '(no reason)'}`
    : `phase no-ping: still connected after ${Math.round(r1.after / 1000)}s`);

  log(`phase ping: reconnect and ping every ${PING_MS / 1000}s for ${PING_PHASE_MS / 60_000} min`);
  const phase2Start = Date.now();
  let drops = 0;
  const conn = openPort(onEvent('ping'), (reason) => {
    drops++;
    log(`phase ping: disconnected: ${reason ?? '(no reason)'}`);
  });
  await compareWithSearch(conn.call, 'no-ping', phase1Start);
  const timer = setInterval(() => conn.call('ping'), PING_MS);
  await new Promise((resolve) => setTimeout(resolve, PING_PHASE_MS));
  clearInterval(timer);
  log(`phase ping: finished with ${drops} disconnects`);
  if (drops === 0) await compareWithSearch(conn.call, 'ping', phase2Start);
  log('done');
}

run().catch((e) => log(`error: ${e?.stack ?? e}`));
