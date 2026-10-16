import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import vm from 'node:vm';

// Load the classic scripts the worker uses, as the worker would.
const context = vm.createContext({});
for (const file of ['../site/yfuzzy.min.js', '../site/fuzzy-core.js']) {
  vm.runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), context);
}
vm.runInContext('this.exports = { yfuzzy, createFuzzyCore };', context);
const { yfuzzy, createFuzzyCore } = context.exports;

// Each word starts with a letter of "kuraudo": yfuzzy matches it by initials at tier 1.
const INITIALS = { id: 'initials', title: 'Kids Use Red Apples Under Dark Oaks', url: 'https://example.com/i' };
const items = [
  { id: 'a', title: 'クラウドの設定', url: 'https://example.com/a' },
  INITIALS,
  { id: 'b', title: '家のインターネット回線', url: 'https://example.com/b' },
  { id: 'c', title: 'クラウド請求書', url: 'https://example.com/c' },
  { id: 'd', title: 'Weather', url: 'https://example.com/d' },
];

const ids = (core, query) => [...core.search(query)].flat().map((hit) => hit.id);

describe('createFuzzyCore', () => {
  it('finds katakana titles from a romaji query, newest chunk first', () => {
    const core = createFuzzyCore(yfuzzy, { chunkSize: 2 });
    core.load(items);
    assert.deepEqual(ids(core, 'kuraudo'), ['a', 'c']);
  });

  it('drops initials-style matches that yfuzzy itself returns', () => {
    const raw = yfuzzy.search('kuraudo', [INITIALS], { getText: (x) => x.title || x.url, maxTier: 1 });
    // Array.from builds the array in this realm; arrays made inside the vm context fail deepEqual.
    assert.deepEqual(
      Array.from(raw, (hit) => hit.kind),
      ['initials'],
      'precondition: yfuzzy matches the title by initials',
    );
    const core = createFuzzyCore(yfuzzy);
    core.load([INITIALS]);
    assert.deepEqual(ids(core, 'kuraudo'), []);
  });

  it('matches long vowels typed as doubled vowels or hyphens', () => {
    const core = createFuzzyCore(yfuzzy);
    core.load(items);
    assert.deepEqual(ids(core, 'intaan'), ['b']);
    assert.deepEqual(ids(core, 'inta-n'), ['b']);
  });

  it('requires every word of a multi-word query', () => {
    const core = createFuzzyCore(yfuzzy);
    core.load([
      { id: 'both', title: 'クラウド サーバー 一覧', url: 'https://example.com/1' },
      { id: 'one', title: 'クラウド 設定', url: 'https://example.com/2' },
    ]);
    assert.deepEqual(ids(core, 'kuraudo saabaa'), ['both']);
  });

  it('yields one step per chunk so a caller can stop in between', () => {
    const core = createFuzzyCore(yfuzzy, { chunkSize: 2 });
    core.load(items);
    assert.equal(core.chunkCount, 3);
    assert.equal([...core.search('kuraudo')].length, 3);
  });

  it('searches replaced items by their new text and hides the old copy', () => {
    const core = createFuzzyCore(yfuzzy, { chunkSize: 2 });
    core.load(items);
    core.upsert([{ id: 'a', title: 'Renamed', url: 'https://example.com/a' }]);
    assert.deepEqual(ids(core, 'kuraudo'), ['c']);
    core.upsert([{ id: 'e', title: 'クラウド新着', url: 'https://example.com/e' }]);
    assert.deepEqual(ids(core, 'kuraudo'), ['e', 'c']);
  });

  it('forgets removed URLs in both loaded and added items', () => {
    const core = createFuzzyCore(yfuzzy, { chunkSize: 2 });
    core.load(items);
    core.upsert([{ id: 'e', title: 'クラウド新着', url: 'https://example.com/e' }]);
    core.removeUrls(['https://example.com/c', 'https://example.com/e']);
    assert.deepEqual(ids(core, 'kuraudo'), ['a']);
  });

  it('builds chunk indexes ahead of time until all are built', () => {
    const core = createFuzzyCore(yfuzzy, { chunkSize: 2 });
    core.load(items);
    assert.equal(core.warm(0), true);
    assert.equal(core.warm(2), true);
    assert.equal(core.warm(3), false);
  });
});
