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
  resultIds: new Set(),
  limit: RENDER_STEP,
  // reading matches from the fuzzy worker
  fuzzy: [],
  fuzzyIds: new Set(),
  fuzzySeq: 0,
  fuzzyRunning: false,
};

// ---- formatting ----

const timeFmt = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });
const yearDateFmt = new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const dayMonthFmt = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' });
const shortDateTimeFmt =new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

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
// Reading matches from yfuzzy that the substring search missed (e.g. "kuraudo" for クラウド).
const fuzzyList = () => (state.indexReady && state.query ? newestFirst(state.fuzzy) : []);

function renderStatus() {
  const busy = state.searching || state.fuzzyRunning;
  const status = $('search-status');
  status.textContent = busy ? '検索中…' : '';
  status.hidden = !busy;
}

// `time` is the time column's content: a string, or an element for the stacked date and time.
// The title is the link; CSS stretches its hit area over the row so the count button stays valid HTML.
function historyRow(group, time) {
  const { item, items } = group;
  const row = el('div', 'row');
  row.title = item.url;
  const timeCell = el('span', 'row__time');
  timeCell.append(time);
  let titleCell;
  if (isWebUrl(item.url)) {
    titleCell = el('a', 'row__title row__link', item.title || item.url);
    titleCell.href = item.url;
    row.classList.add('row--link');
  } else {
    titleCell = el('span', 'row__title', item.title || item.url);
  }
  let countCell;
  if (items.length > 1) {
    countCell = el('button', 'row__count', `${items.length}件 ›`);
    countCell.type = 'button';
    countCell.setAttribute('aria-expanded', 'false');
    countCell.setAttribute('aria-label', `同じ題名の履歴${items.length}件を表示`);
    countCell.addEventListener('click', (e) => {
      e.preventDefault();
      toggleGroup(countCell, items);
    });
  } else {
    countCell = el('span', '');
  }
  row.append(timeCell, icon(item.url), titleCell, countCell, el('span', 'row__host', hostOf(item.url)));
  return row;
}

// ---- grouped pages popover ----

function pathOf(url) {
  try {
    const u = new URL(url);
    return decodeURI(u.pathname + u.search + u.hash);
  } catch {
    return url;
  }
}

let openGroup = null; // { button, pop }

function closeGroup() {
  if (!openGroup) return;
  openGroup.button.setAttribute('aria-expanded', 'false');
  openGroup.pop.remove();
  openGroup = null;
}

// Lists every page collapsed into a row, right under its count button, without moving the list.
function toggleGroup(button, items) {
  const wasOpen = openGroup?.button === button;
  closeGroup();
  if (wasOpen) return;
  const pop = el('div', 'pop');
  pop.setAttribute('role', 'dialog');
  for (const item of items) {
    const link = isWebUrl(item.url) ? el('a', 'pop__item') : el('div', 'pop__item');
    if (link.tagName === 'A') link.href = item.url;
    link.title = item.url;
    link.append(el('span', 'pop__time', shortDateTimeFmt.format(item.lastVisitTime)), el('span', 'pop__path', pathOf(item.url)));
    pop.append(link);
  }
  document.body.append(pop);
  const rect = button.getBoundingClientRect();
  const left = Math.max(16, Math.min(rect.right - pop.offsetWidth, innerWidth - 16 - pop.offsetWidth));
  pop.style.left = `${left + scrollX}px`;
  pop.style.top = `${rect.bottom + scrollY + 6}px`;
  button.setAttribute('aria-expanded', 'true');
  openGroup = { button, pop };
}

document.addEventListener('click', (e) => {
  if (openGroup && !openGroup.pop.contains(e.target) && !openGroup.button.contains(e.target)) closeGroup();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeGroup();
});

function stackedTime(t) {
  const cell = el('span', 'row__stack');
  cell.append(el('span', '', dayMonthFmt.format(t)), el('span', '', timeFmt.format(t)));
  return cell;
}

// Collapses pages that share a site and a title (e.g. the same page with different query
// parameters) into the newest one, keeping first-seen order.
function groupByTitle(items) {
  const groups = new Map();
  for (const item of items) {
    const key = `${hostOf(item.url)}\n${item.title || item.url}`;
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { item, items: [item] });
  }
  return [...groups.values()];
}

function renderHistory() {
  renderStatus();
  const list = $('history-list');
  const all = currentList();
  const fuzzy = fuzzyList();
  const shown = state.indexReady ? all.slice(0, state.limit) : all;
  const frag = document.createDocumentFragment();
  const days = new Map();
  for (const item of shown) {
    const start = dayStart(item.lastVisitTime);
    if (!days.has(start)) days.set(start, []);
    days.get(start).push(item);
  }
  for (const [start, items] of days) {
    frag.append(el('h2', 'day', dayLabel(start)));
    for (const group of groupByTitle(items)) {
      frag.append(historyRow(group, timeFmt.format(group.item.lastVisitTime)));
    }
  }
  const fuzzyShown = shown.length === all.length ? fuzzy.slice(0, Math.max(0, state.limit - all.length)) : [];
  if (fuzzyShown.length) {
    frag.append(el('h2', 'day day--section', '読みが一致した履歴'));
    for (const group of groupByTitle(fuzzyShown)) {
      frag.append(historyRow(group, stackedTime(group.item.lastVisitTime)));
    }
  }
  list.replaceChildren(frag);

  const total = all.length + fuzzy.length;
  const end = $('history-end');
  end.hidden =
    state.searching || state.fuzzyRunning || (state.indexReady ? shown.length + fuzzyShown.length < total : !state.exhausted);
  end.textContent = total
    ? 'これより前の履歴はありません'
    : state.query
      ? '一致する履歴はありません'
      : '履歴はありません';

  if (hasMore() && sentinelVisible()) setTimeout(showMore, 0);
}

// Batches redraws with a timer rather than requestAnimationFrame, which the browser slows down for
// windows it considers hidden behind others.
let renderQueued = false;
const scheduleRender = () => {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => {
    renderQueued = false;
    renderHistory();
  }, 0);
};

const historyVisible = () => !$('history-view').hidden;
// A hidden element reports a zero rect, so only trust the position while the list is on screen.
const sentinelVisible = () => historyVisible() && $('sentinel').getBoundingClientRect().top < innerHeight + 600;
const hasMore = () =>
  state.indexReady ? state.limit < state.results.length + state.fuzzy.length : !state.exhausted;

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
    postFuzzy({ type: 'load', items: state.index.newestFirst().map(slim) });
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
  state.resultIds = state.query ? new Set(state.results.map((item) => item.id)) : new Set();
  if (resetLimit) state.limit = RENDER_STEP;
  state.searching = false;
  startFuzzy();
  renderHistory();
}

// ---- reading matches (yfuzzy in a worker) ----
// yfuzzy matches romaji and kana readings ("kuraudo" → クラウド). It runs in a worker, newest
// chunks first, and its hits are shown after the substring results.

const FUZZY_MIN_LENGTH = 2;
const FUZZY_RENDER_INTERVAL_MS = 150;

// Hits arrive once per chunk; redrawing the whole list for each would keep the main thread busy.
let fuzzyRenderTimer = null;
function scheduleFuzzyRender() {
  if (fuzzyRenderTimer) return;
  fuzzyRenderTimer = setTimeout(() => {
    fuzzyRenderTimer = null;
    scheduleRender();
  }, FUZZY_RENDER_INTERVAL_MS);
}
const slim = (item) => ({ id: item.id, title: item.title, url: item.url });
let fuzzyWorker = null;

function stopFuzzy() {
  fuzzyWorker = null;
  state.fuzzyRunning = false;
  scheduleRender();
}

try {
  fuzzyWorker = new Worker('/fuzzy-worker.js');
  fuzzyWorker.addEventListener('error', stopFuzzy);
  fuzzyWorker.addEventListener('message', ({ data }) => {
    if (data.seq !== state.fuzzySeq) return;
    if (data.type === 'hits') {
      let added = 0;
      for (const hit of data.hits) {
        if (state.resultIds.has(hit.id) || state.fuzzyIds.has(hit.id)) continue;
        const item = state.index.get(hit.id);
        if (!item) continue;
        state.fuzzyIds.add(hit.id);
        state.fuzzy.push(item);
        added++;
      }
      if (added) scheduleFuzzyRender();
    } else if (data.type === 'done') {
      state.fuzzyRunning = false;
      clearTimeout(fuzzyRenderTimer);
      fuzzyRenderTimer = null;
      scheduleRender();
    }
  });
} catch {
  fuzzyWorker = null;
}

const postFuzzy = (message) => fuzzyWorker?.postMessage(message);

function startFuzzy() {
  state.fuzzySeq++;
  state.fuzzy = [];
  state.fuzzyIds = new Set();
  // yfuzzy compares the whole query as one string, so multi-word queries stay substring only.
  const single = state.query.length >= FUZZY_MIN_LENGTH && !/\s/.test(state.query);
  state.fuzzyRunning = Boolean(fuzzyWorker && single);
  if (state.fuzzyRunning) postFuzzy({ type: 'search', seq: state.fuzzySeq, query: state.query });
}

function indexUpsert(items) {
  state.index.upsert(items);
  postFuzzy({ type: 'upsert', items: items.map(slim) });
}

function applyQuery(query) {
  closeGroup();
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
    indexUpsert(res);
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
  postFuzzy({ type: 'remove', urls });
  const gone = new Set(urls);
  for (const [id, item] of state.pageItems) if (gone.has(item.url)) state.pageItems.delete(id);
  if (state.indexReady) refreshResults(false);
  else renderHistory();
}

function clearAll() {
  state.index.clear();
  postFuzzy({ type: 'load', items: [] });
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
  closeGroup();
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
      indexUpsert([data]);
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
