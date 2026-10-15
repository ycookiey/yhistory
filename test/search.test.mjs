import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createIndex, haystackOf, normalize, parseQuery } from '../site/search.js';

const item = (id, title, url, lastVisitTime) => ({ id, title, url, lastVisitTime });

describe('normalize', () => {
  it('folds case, width and hiragana into one form', () => {
    assert.equal(normalize('GitHub'), 'github');
    assert.equal(normalize('ｸﾗｳﾄﾞ'), normalize('クラウド'));
    assert.equal(normalize('くらうど'), normalize('クラウド'));
    assert.equal(normalize('ＡＢＣ１２３'), 'abc123');
  });

  it('treats missing text as empty', () => {
    assert.equal(normalize(undefined), '');
    assert.equal(normalize(null), '');
  });
});

describe('haystackOf', () => {
  it('includes the decoded URL so Japanese paths match', () => {
    const h = haystackOf(item('1', 'Wiki', 'https://ja.wikipedia.org/wiki/%E5%B1%A5%E6%AD%B4', 0));
    assert.ok(h.includes('履歴'));
    assert.ok(h.includes('wikipedia.org'));
  });

  it('keeps a URL with broken percent-encoding as is', () => {
    assert.ok(haystackOf(item('1', '', 'https://example.com/%E5%', 0)).includes('%e5%'));
  });
});

describe('parseQuery', () => {
  it('splits on any whitespace, including the full-width space', () => {
    assert.deepEqual(parseQuery('  GitHub　yhooky  '), ['github', 'yhooky']);
    assert.deepEqual(parseQuery('   '), []);
  });
});

describe('createIndex', () => {
  const build = () => {
    const index = createIndex();
    index.upsert([
      item('1', 'yhooky - GitHub', 'https://github.com/ycookiey/yhooky', 100),
      item('2', 'クラウドの設定', 'https://example.com/a', 300),
      item('3', 'Cloudflare Dashboard', 'https://dash.cloudflare.com/', 200),
    ]);
    return index;
  };

  it('lists everything newest first for an empty query', () => {
    assert.deepEqual(build().search('').map((i) => i.id), ['2', '3', '1']);
  });

  it('requires every term to appear in the title or URL', () => {
    const index = build();
    assert.deepEqual(index.search('github yhooky').map((i) => i.id), ['1']);
    assert.deepEqual(index.search('github cloudflare').map((i) => i.id), []);
    assert.deepEqual(index.search('dash.cloudflare').map((i) => i.id), ['3']);
  });

  it('matches across hiragana and katakana', () => {
    assert.deepEqual(build().search('くらうど').map((i) => i.id), ['2']);
  });

  it('replaces an item on upsert and re-sorts', () => {
    const index = build();
    index.upsert([item('1', 'yhooky - GitHub', 'https://github.com/ycookiey/yhooky', 400)]);
    assert.equal(index.size, 3);
    assert.deepEqual(index.search('').map((i) => i.id), ['1', '2', '3']);
    index.upsert([item('3', 'Renamed', 'https://dash.cloudflare.com/', 200)]);
    assert.deepEqual(index.search('cloudflare dashboard').map((i) => i.id), []);
    assert.deepEqual(index.search('renamed').map((i) => i.id), ['3']);
  });

  it('removes items by URL', () => {
    const index = build();
    index.removeUrls(['https://example.com/a']);
    assert.equal(index.size, 2);
    assert.deepEqual(index.search('くらうど'), []);
  });

  it('empties on clear', () => {
    const index = build();
    index.clear();
    assert.equal(index.size, 0);
    assert.deepEqual(index.search(''), []);
  });
});
