import { createClient } from './client.js';
import { extensionId, faviconUrl } from './config.js';

const PAGE_SIZE = 150;
const SYNC_LIMIT = 1000;
const SYNC_OVERLAP_MS = 60_000;
const TITLE_REFRESH_MS = 3_000;
const SEARCH_DEBOUNCE_MS = 200;
const INSTALL_URL = 'https://github.com/ycookiey/yhistory#入れ方';

const $ = (id) => document.getElementById(id);
const extId = extensionId();

const state = {
  query: new URLSearchParams(location.search).get('q') ?? '',
  items: new Map(),
  cursor: Date.now(),
  exhausted: false,
  loading: false,
  syncedAt: 0,
  generation: 0,
  everConnected: false,
};

// ---- formatting ----

const timeFmt = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });
const yearDateFmt = new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const shortDateTimeFmt = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const dayStart = (t) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

function dayLabel(start) {
  const today = dayStart(Date.now());
  if (start === today) return '今日';
  if (start === dayStart(today - 1)) return '昨日';
  const d = new Date(start);
  return d.getFullYear() === new Date().getFullYear() ? dateFmt.format(d) : yearDateFmt.format(d);
}

const isWebUrl = (url) => /^https?:\/\//i.test(url);

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(url) {
  const img = el('img', 'row__icon');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  if (extId && isWebUrl(url)) {
    img.src = faviconUrl(extId, url);
    img.addEventListener('error', () => img.classList.add('is-missing'), { once: true });
  } else {
    img.classList.add('is-missing');
  }
  return img;
}

const RESTORE_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v4.5h4.5"/></svg>';

// ---- notice ----

function showNotice(kind, detail) {
  const notice = $('notice');
  notice.replaceChildren();
  if (!kind) {
    notice.hidden = true;
    return;
  }
  const message =
    kind === 'missing'
      ? '履歴を表示するには、拡張機能yhistoryを入れる必要があります。入れたら、ページを開き直してください。'
      : '拡張機能yhistoryに接続できません。拡張機能の画面で、yhistoryが有効になっているかを確かめてください。';
  notice.append(message, ' ');
  const link = el('a', '', '入れ方');
  link.href = INSTALL_URL;
  notice.append(link);
  if (detail) notice.append(el('br'), el('span', '', detail));
  notice.hidden = false;
}

// ---- history view ----

function merge(list) {
  for (const item of list) state.items.set(item.id, item);
}

function renderHistory() {
  const list = $('history-list');
  const sorted = [...state.items.values()].sort((a, b) => b.lastVisitTime - a.lastVisitTime);
  const frag = document.createDocumentFragment();
  let currentDay = null;
  for (const item of sorted) {
    const start = dayStart(item.lastVisitTime);
    if (start !== currentDay) {
      currentDay = start;
      frag.append(el('h2', 'day', dayLabel(start)));
    }
    const row = isWebUrl(item.url) ? el('a', 'row') : el('div', 'row');
    if (row.tagName === 'A') row.href = item.url;
    row.title = item.url;
    row.append(
      el('span', 'row__time', timeFmt.format(item.lastVisitTime)),
      icon(item.url),
      el('span', 'row__title', item.title || item.url),
      el('span', 'row__host', hostOf(item.url)),
    );
    frag.append(row);
  }
  list.replaceChildren(frag);

  const end = $('history-end');
  end.hidden = !state.exhausted;
  end.textContent = sorted.length
    ? 'これより前の履歴はありません'
    : state.query
      ? '一致する履歴はありません'
      : '履歴はありません';
}

const sentinelVisible = () => $('sentinel').getBoundingClientRect().top < innerHeight + 600;

async function loadMore() {
  if (state.loading || state.exhausted || !client.connected()) return;
  const gen = state.generation;
  state.loading = true;
  try {
    const res = await client.call('history.search', {
      text: state.query,
      startTime: 0,
      endTime: state.cursor,
      maxResults: PAGE_SIZE,
    });
    if (gen !== state.generation) return;
    merge(res);
    if (res.length < PAGE_SIZE) {
      state.exhausted = true;
    } else {
      const oldest = Math.min(...res.map((i) => i.lastVisitTime));
      state.cursor = oldest < state.cursor ? oldest : state.cursor - 1;
    }
    renderHistory();
  } finally {
    if (gen === state.generation) state.loading = false;
  }
  if (gen === state.generation && !state.exhausted && sentinelVisible()) loadMore();
}

function loadFirst() {
  state.generation++;
  state.items.clear();
  state.cursor = Date.now();
  state.syncedAt = Date.now();
  state.exhausted = false;
  state.loading = false;
  renderHistory();
  $('history-end').hidden = true;
  return loadMore();
}

// Fetches pages visited since the last sync. Used after reconnecting and for live updates.
async function syncRecent() {
  if (!client.connected() || !state.syncedAt) return;
  const gen = state.generation;
  const now = Date.now();
  const res = await client.call('history.search', {
    text: state.query,
    startTime: state.syncedAt - SYNC_OVERLAP_MS,
    maxResults: SYNC_LIMIT,
  });
  if (gen !== state.generation) return;
  if (res.length >= SYNC_LIMIT) {
    loadFirst();
    return;
  }
  merge(res);
  state.syncedAt = now;
  renderHistory();
}

let syncTimer = null;
const scheduleSync = (ms) => {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncRecent().catch(() => {}), ms);
};

function removeUrls(urls) {
  const gone = new Set(urls);
  for (const [id, item] of state.items) if (gone.has(item.url)) state.items.delete(id);
  renderHistory();
}

// ---- recently closed view ----

async function loadClosed() {
  if (!client.connected()) return;
  const sessions = await client.call('sessions.getRecentlyClosed', {});
  const frag = document.createDocumentFragment();
  for (const s of sessions) {
    const time = shortDateTimeFmt.format((s.lastModified ?? 0) * 1000);
    const tab = s.tab;
    const sessionId = tab?.sessionId ?? s.window?.sessionId;
    const row = el('button', 'row');
    row.type = 'button';
    if (tab) {
      row.title = tab.url;
      row.append(
        el('span', 'row__time', time),
        icon(tab.url),
        el('span', 'row__title', tab.title || tab.url),
        el('span', 'row__host', hostOf(tab.url)),
      );
    } else {
      const tabs = s.window?.tabs ?? [];
      row.append(
        el('span', 'row__time', time),
        el('span', ''),
        el('span', 'row__title', `タブ${tabs.length}個のウィンドウ`),
        el('span', 'row__host', ''),
      );
    }
    const action = el('span', 'row__action');
    action.innerHTML = RESTORE_SVG;
    row.append(action);
    row.setAttribute('aria-label', `開き直す: ${row.querySelector('.row__title').textContent}`);
    row.addEventListener('click', () => client.call('sessions.restore', { sessionId }).catch(() => {}));
    frag.append(row);
    for (const t of tab ? [] : (s.window?.tabs ?? [])) {
      const sub = el('div', 'row row--sub');
      sub.title = t.url;
      sub.append(el('span', ''), icon(t.url), el('span', 'row__title', t.title || t.url), el('span', 'row__host', hostOf(t.url)), el('span', ''));
      frag.append(sub);
    }
  }
  $('closed-list').replaceChildren(frag);
  $('closed-end').hidden = sessions.length > 0;
}

// ---- views ----

const currentView = () => (location.hash === '#closed' ? 'closed' : 'history');

function applyView() {
  const view = currentView();
  $('history-view').hidden = view !== 'history';
  $('closed-view').hidden = view !== 'closed';
  for (const tab of document.querySelectorAll('.tab')) {
    if (tab.dataset.view === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (view === 'closed') loadClosed().catch(() => {});
}

// ---- connection ----

function onEvent(name, data) {
  if (name === 'history.onVisited') {
    if (!state.query) {
      merge([data]);
      renderHistory();
    }
    scheduleSync(state.query ? 1_000 : TITLE_REFRESH_MS);
  } else if (name === 'history.onVisitRemoved') {
    if (data?.allHistory) loadFirst();
    else removeUrls(data?.urls ?? []);
  } else if (name === 'sessions.onChanged') {
    if (currentView() === 'closed') loadClosed().catch(() => {});
  }
}

function onState(kind, detail) {
  if (kind === 'connected') {
    showNotice(null);
    if (!state.everConnected) {
      state.everConnected = true;
      loadFirst();
    } else {
      syncRecent().catch(() => {});
    }
    if (currentView() === 'closed') loadClosed().catch(() => {});
  } else if (kind === 'missing') {
    showNotice('missing');
  } else if (kind === 'disconnected' && !state.everConnected) {
    showNotice('unreachable', detail);
  }
}

const client = createClient({ extensionId: extId, onEvent, onState });

// ---- input ----

const input = $('q');
input.value = state.query;
let searchTimer = null;
input.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const q = input.value.trim();
    if (q === state.query) return;
    state.query = q;
    if (client.connected()) loadFirst();
  }, SEARCH_DEBOUNCE_MS);
});

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== input && currentView() === 'history') {
    e.preventDefault();
    input.focus();
  } else if (e.key === 'Escape' && document.activeElement === input && input.value) {
    input.value = '';
    input.dispatchEvent(new Event('input'));
  }
});

new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) loadMore();
}, { rootMargin: '600px' }).observe($('sentinel'));

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && client.connected()) syncRecent().catch(() => {});
});

addEventListener('hashchange', applyView);
applyView();
client.connect();
