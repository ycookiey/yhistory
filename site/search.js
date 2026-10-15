// Local substring search over history items. Kept free of DOM access so it can move into a worker.

const HIRAGANA = /[ぁ-ゖ]/g;

// Folds width (NFKC), case, and hiragana into katakana so that e.g. "ｸﾗｳﾄﾞ", "くらうど" and "クラウド" match.
export const normalize = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(HIRAGANA, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

function decodeUrl(url) {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

// Text a query is matched against: the title plus the URL with percent-encoding undone.
export const haystackOf = (item) => normalize(`${item.title ?? ''} ${decodeUrl(item.url ?? '')}`);

export const parseQuery = (query) => normalize(query).split(/\s+/).filter(Boolean);

export const matchesAll = (haystack, terms) => terms.every((t) => haystack.includes(t));

// Holds every history item with its precomputed haystack, newest first on demand.
export function createIndex() {
  const items = new Map();
  const haystacks = new Map();
  let sorted = null;

  return {
    get size() {
      return items.size;
    },
    get(id) {
      return items.get(id);
    },
    upsert(list) {
      for (const item of list) {
        items.set(item.id, item);
        haystacks.set(item.id, haystackOf(item));
      }
      sorted = null;
    },
    removeUrls(urls) {
      const gone = new Set(urls);
      for (const [id, item] of items) {
        if (gone.has(item.url)) {
          items.delete(id);
          haystacks.delete(id);
        }
      }
      sorted = null;
    },
    clear() {
      items.clear();
      haystacks.clear();
      sorted = null;
    },
    newestFirst() {
      sorted ??= [...items.values()].sort((a, b) => b.lastVisitTime - a.lastVisitTime);
      return sorted;
    },
    search(query) {
      const terms = parseQuery(query);
      const all = this.newestFirst();
      if (terms.length === 0) return all;
      return all.filter((item) => matchesAll(haystacks.get(item.id), terms));
    },
  };
}
