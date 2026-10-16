// Chunked fuzzy search over history with yfuzzy, newest items first.
// A classic script (not a module) so the worker can load it next to yfuzzy.min.js with importScripts.
/* exported createFuzzyCore */

// Only tier 1 hits whose match is at the start, at a word start or inside the text are kept: on long
// titles, tier 2 and initials matches (each word's first letter) hit unrelated pages far more often
// than not. Needs yfuzzy 0.5.0 or later for `kind`.
const KEPT_KINDS = new Set(['prefix', 'word', 'inner']);

function createFuzzyCore(yfuzzy, { chunkSize = 2000 } = {}) {
  const getText = (item) => item.title || item.url || '';
  let base = []; // newest first, as loaded
  let chunks = []; // yfuzzy index per chunk of `base`, built on demand
  let extra = new Map(); // id -> item added or changed after load
  let hidden = new Set(); // ids in `base` that were removed or replaced by `extra`

  const kept = (hit) => hit.tier === 1 && KEPT_KINDS.has(hit.kind);
  const toHit = (hit) => ({ id: hit.item.id, score: hit.score });
  const searchIndex = (index, query) => index.search(query, { maxTier: 1 }).filter(kept);

  function chunk(n) {
    chunks[n] ??= yfuzzy.createIndex(base.slice(n * chunkSize, (n + 1) * chunkSize), { getText });
    return chunks[n];
  }

  return {
    load(items) {
      base = items;
      chunks = [];
      extra = new Map();
      hidden = new Set();
    },
    upsert(items) {
      for (const item of items) {
        extra.set(item.id, item);
        hidden.add(item.id);
      }
    },
    removeUrls(urls) {
      const gone = new Set(urls);
      for (const [id, item] of extra) if (gone.has(item.url)) extra.delete(id);
      for (const item of base) if (gone.has(item.url)) hidden.add(item.id);
    },
    get chunkCount() {
      return Math.ceil(base.length / chunkSize);
    },
    // Builds one chunk's index ahead of time; returns false once all are built.
    warm(n) {
      if (n >= this.chunkCount) return false;
      chunk(n);
      return true;
    },
    // Yields the hits of one step at a time (recent changes first, then each chunk), so a caller
    // can stop between steps when a newer query arrives.
    *search(query) {
      if (extra.size) {
        const index = yfuzzy.createIndex([...extra.values()], { getText });
        yield searchIndex(index, query).map(toHit);
      }
      for (let n = 0; n < this.chunkCount; n++) {
        yield searchIndex(chunk(n), query)
          .filter((hit) => !hidden.has(hit.item.id))
          .map(toHit);
      }
    },
  };
}
