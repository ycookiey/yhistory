// Keeps the values that must agree across the extension, the dev build and the site in sync.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { EXTENSION_IDS } from '../site/config.js';
import { devManifest, extensionIdFromKey, readJson } from '../scripts/lib.mjs';

const manifest = readJson('extension/manifest.json');
const dev = readJson('scripts/dev-extension.json');
const prodId = extensionIdFromKey(manifest.key);
const devId = extensionIdFromKey(dev.key);
const prodOrigins = Object.keys(EXTENSION_IDS).filter((o) => o !== dev.origin);

describe('extension identity', () => {
  it('derives IDs from keys the same way Chrome does', () => {
    // TODO: confirm this pair against the ID the browser shows after loading extension-dev/,
    // then replace this line with a note saying where it was confirmed.
    assert.equal(
      extensionIdFromKey('MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArj0tY4OSpyQ3iCv7/QerOSZ6BQhRVb0wErLnLk/UtM0RPG33MBgVl80AL9nzLGzUgEjVkanhm2q+GY4GTSuSvUV8KEYQc5yQcPRQoHOkLVl7tykMOspRndvqFyKht6Eb4DW8sjAcnjIj1cDB1nrWWKUrYSZrNnO3aXcMtanNTyPwlAzW2Ts1B5BU0JJ1Zy9QXYpawfo3XplyfotOhyoiw00EYD+JSsSEGDLGr+olJLo4vKH6SGoiVlbPc/V3QBQYzcLaNkj+LuWAP8LcRlv1oFlp7W8YVmxtUKp27vB0Kjn2vepK6GYuE0K640I25N56JHtWiEtqxFBrCWkoS280FQIDAQAB'),
      'cakbdiiakenakdfpjkffdnoacgfkhjjo',
    );
  });

  it('site config points each origin at the matching extension', () => {
    assert.equal(prodOrigins.length, 1);
    assert.equal(EXTENSION_IDS[prodOrigins[0]], prodId);
    assert.equal(EXTENSION_IDS[dev.origin], devId);
    assert.notEqual(prodId, devId);
  });
});

describe('production manifest', () => {
  const pattern = `${prodOrigins[0]}/*`;

  it('allows only the production site', () => {
    assert.deepEqual(manifest.externally_connectable, { matches: [pattern] });
    assert.deepEqual(manifest.web_accessible_resources, [{ resources: ['_favicon/*'], matches: [pattern] }]);
  });

  it('keeps the permission set fixed', () => {
    assert.deepEqual(manifest.permissions, ['history', 'sessions', 'favicon']);
    assert.equal(manifest.host_permissions, undefined);
    assert.equal(manifest.content_scripts, undefined);
  });

  it('redirects the history page to the site root', () => {
    assert.deepEqual(manifest.chrome_url_overrides, { history: 'redirect.html' });
    assert.equal(manifest.externally_connectable.matches[0].replace(/\*$/, ''), `${prodOrigins[0]}/`);
  });
});

describe('development manifest', () => {
  const built = devManifest(manifest, dev);
  const pattern = `${dev.origin}/*`;

  it('differs from production only in identity, allowed origin and the history override', () => {
    const { name, key, externally_connectable, web_accessible_resources, ...rest } = built;
    const { name: _n, key: _k, externally_connectable: _e, web_accessible_resources: _w, chrome_url_overrides, ...prodRest } = manifest;
    assert.deepEqual(rest, prodRest);
    assert.ok(chrome_url_overrides);
    assert.equal(name, `${manifest.name} (dev)`);
    assert.equal(key, dev.key);
    assert.deepEqual(externally_connectable, { matches: [pattern] });
    assert.deepEqual(web_accessible_resources, [{ resources: ['_favicon/*'], matches: [pattern] }]);
  });

  it('leaves the production manifest untouched', () => {
    assert.deepEqual(readJson('extension/manifest.json'), manifest);
  });
});

describe('site headers', () => {
  const headers = readFileSync(new URL('../site/_headers', import.meta.url), 'utf8');
  const csp = /Content-Security-Policy: (.+)/.exec(headers)[1];
  const directive = (name) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));

  it('lets the page load favicons from the production extension only', () => {
    assert.equal(directive('img-src'), `img-src 'self' chrome-extension://${prodId}`);
  });

  it('allows scripts only from the site itself and forbids framing', () => {
    assert.equal(directive('script-src'), "script-src 'self'");
    assert.equal(directive('default-src'), "default-src 'none'");
    assert.equal(directive('frame-ancestors'), "frame-ancestors 'none'");
  });
});
