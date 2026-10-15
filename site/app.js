import { createClient } from './client.js';
import { extensionId, faviconUrl } from './config.js';
import { createIndex } from './search.js';

const PAGE_SIZE = 150;
const RENDER_STEP = 200;
const SYNC_LIMIT = 1000;
const SYNC_OVERLAP_MS = 60_000;
const TITLE_REFRESH_MS = 3_000;
const SEARCH_DEBOUNCE_MS = 120;
const INSTALL_URL = 'https://github.com/ycookiey/yhistory#入れ方';

const $ = (id) => document.getElementById(id);
const extId = extensionId();

const state = {
  query: (new URLSearchParams(location.search).get('q') ?? '').trim(),
  generation: 0,
  everConnected: false,
  searching: false,
  syncedAt: 0,
  // paged mode
  pageItems: new Map(),
  cursor: Date.now(),
  exhausted: false,
  loading: false,
  // index mode
  index: createIndex(),
  indexReady: false,
  indexLoading: false,
  results: [],
  limit: RENDER_STEP,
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
// Until the whole history is loaded into the local index, the list is paged from the browser's own
// search (paged mode). Once the index is ready, listing and searching both run locally (index mode).

const newestFirst = (items) => [...items].sort((a, b) => b.lastVisitTime - a.lastVisitTime);

const currentList = () => (state.indexReady ? state.results : newestFirst(state.pageItems.values()));

function renderStatus() {
  const status = $('search-status');
  status.textContent = state.searching ? '検索中…' : '';
  status.hidden = !state.searching;
}

function renderHistory() {
  renderStatus();
  const list = $('history-list');
  const all = currentList();
  const shown = state.indexReady ? all.slice(0, state.limit) : all;
  const frag = document.createDocumentFragment();
  let currentDay = null;
  for (const item of shown) {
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
  end.hidden = state.searching || (state.indexReady ? shown.length < all.length : !state.exhausted);
  end.textContent = all.length
    ? 'これより前の履歴はありません'
    : state.query
      ? '一致する履歴はありません'
      : '履歴はありません';

  if (hasMore() && sentinelVisible()) setTimeout(showMore, 0);
}

const historyVisible = () => !$('history-view').hidden;
// A hidden element reports a zero rect, so only trust the position while the list is on screen.
const sentinelVisible = () => historyVisible() && $('sentinel').getBoundingClientRect().top < innerHeight + 600;
const hasMore = () => (state.indexReady ? state.limit < state.results.length : !state.exhausted);

function showMore() {
  if (!historyVisible() || !hasMore()) return;
  if (state.indexReady) {
    state.limit += RENDER_STEP;
    renderHistory();
  } else {
    loadPage(false);
  }
}

// Paged mode: fetches one page from the browser's search. With `reset`, starts over for the current
// query but keeps the old list on screen until the first page arrives.
async function loadPage(reset) {
  if (!client.connected() || state.indexReady) return;
  if (reset) {
    state.generation++;
    state.cursor = Date.now();
    state.syncedAt = Date.now();
    state.exhausted = false;
    state.loading = false;
    state.searching = true;
    renderStatus();
  }
  if (state.loading || state.exhausted) return;
  const gen = state.generation;
  state.loading = true;
  try {
    const res = await client.call('history.search', {
      text: state.query,
      startTime: 0,
      endTime: state.cursor,
      maxResults: PAGE_SIZE,
    });
    if (gen !== state.generation || state.indexReady) return;
    if (reset) state.pageItems = new Map();
    for (const item of res) state.pageItems.set(item.id, item);
    if (res.length < PAGE_SIZE) {
      state.exhausted = true;
    } else {
      const oldest = Math.min(...res.map((i) => i.lastVisitTime));
      state.cursor = oldest < state.cursor ? oldest : state.cursor - 1;
    }
    state.searching = false;
    renderHistory();
  } finally {
    if (gen === state.generation) state.loading = false;
  }
}

// Index mode: loads every history item once, then answers listing and search locally.
async function loadIndex() {
  if (state.indexLoading || state.indexReady || !client.connected()) return;
  state.indexLoading = true;
  const startedAt = Date.now();
  try {
    const all = await client.call('history.search', { text: '', startTime: 0, maxResults: 0 });
    state.index.clear();
    state.index.upsert(all);
    state.indexReady = true;
    state.generation++;
    state.syncedAt = startedAt;
    refreshResults(false);
    syncRecent().catch(() => {});
  } finally {
    state.indexLoading = false;
  }
}

function refreshResults(resetLimit) {
  state.results = state.index.search(state.query);
  if (resetLimit) state.limit = RENDER_STEP;
  state.searching = false;
  renderHistory();
}

function applyQuery(query) {
  state.query = query;
  if (scrollY > 0) scrollTo({ top: 0 });
  if (state.indexReady) refreshResults(true);
  else loadPage(true).catch(() => {});
}

// Fetches pages visited since the last sync. Used after reconnecting, on return to the tab and
// shortly after a visit so titles that arrive late are picked up.
async function syncRecent() {
  if (!client.connected() || !state.syncedAt) return;
  const gen = state.generation;
  const now = Date.now();
  const res = await client.call('history.search', {
    text: state.indexReady ? '' : state.query,
    startTime: state.syncedAt - SYNC_OVERLAP_MS,
    maxResults: SYNC_LIMIT,
  });
  if (gen !== state.generation) return;
  if (res.length >= SYNC_LIMIT) {
    if (state.indexReady) {
      state.indexReady = false;
      loadIndex().catch(() => {});
    } else {
      loadPage(true).catch(() => {});
    }
    return;
  }
  state.syncedAt = now;
  if (state.indexReady) {
    state.index.upsert(res);
    refreshResults(false);
  } else {
    for (const item of res) state.pageItems.set(item.id, item);
    renderHistory();
  }
}

let syncTimer = null;
const scheduleSync = (ms) => {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncRecent().catch(() => {}), ms);
};

function removeUrls(urls) {
  state.index.removeUrls(urls);
  const gone = new Set(urls);
  for (const [id, item] of state.pageItems) if (gone.has(item.url)) state.pageItems.delete(id);
  if (state.indexReady) refreshResults(false);
  else renderHistory();
}

function clearAll() {
  state.index.clear();
  state.pageItems = new Map();
  if (state.indexReady) refreshResults(true);
  else loadPage(true).catch(() => {});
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

let refreshTimer = null;

function onEvent(name, data) {
  if (name === 'history.onVisited') {
    if (state.indexReady) {
      state.index.upsert([data]);
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => refreshResults(false), 300);
    } else if (!state.query) {
      state.pageItems.set(data.id, data);
      renderHistory();
    }
    scheduleSync(TITLE_REFRESH_MS);
  } else if (name === 'history.onVisitRemoved') {
    if (data?.allHistory) clearAll();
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
      loadPage(true)
        .then(() => loadIndex())
        .catch(() => {});
    } else {
      syncRecent().catch(() => {});
      if (!state.indexReady) loadIndex().catch(() => {});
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
const scheduleSearch = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const q = input.value.trim();
    if (q !== state.query) applyQuery(q);
  }, SEARCH_DEBOUNCE_MS);
};
// While an IME is composing, the text is not final; search once it is committed.
input.addEventListener('input', (e) => {
  if (!e.isComposing) scheduleSearch();
});
input.addEventListener('compositionend', scheduleSearch);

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
  if (entries.some((e) => e.isIntersecting)) showMore();
}, { rootMargin: '600px' }).observe($('sentinel'));

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && client.connected()) syncRecent().catch(() => {});
});

addEventListener('hashchange', applyView);
applyView();
client.connect();
