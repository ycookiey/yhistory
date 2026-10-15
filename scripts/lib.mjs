import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const readJson = (relPath) => JSON.parse(readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8'));

// Extension ID = first 32 hex digits of SHA-256 over the DER public key, mapped 0-f -> a-p.
export function extensionIdFromKey(base64Key) {
  const hex = createHash('sha256').update(Buffer.from(base64Key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join('');
}

// The development extension differs from the production one only in identity and allowed origin.
export function devManifest(prod, dev) {
  const patterns = [`${dev.origin}/*`];
  const manifest = structuredClone(prod);
  manifest.name = `${prod.name} (dev)`;
  manifest.key = dev.key;
  delete manifest.chrome_url_overrides;
  manifest.externally_connectable = { matches: patterns };
  manifest.web_accessible_resources = prod.web_accessible_resources.map((entry) => ({ ...entry, matches: patterns }));
  return manifest;
}
