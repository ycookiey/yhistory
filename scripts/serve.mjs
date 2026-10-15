// Local server for site/. Applies the headers from site/_headers the way Cloudflare Pages does,
// with the production extension ID swapped for the development one.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { ROOT, extensionIdFromKey, readJson } from './lib.mjs';

const SITE = join(ROOT, 'site');
const dev = readJson('scripts/dev-extension.json');
const port = Number(new URL(dev.origin).port);
const prodId = extensionIdFromKey(readJson('extension/manifest.json').key);
const devId = extensionIdFromKey(dev.key);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

// Only the "/*" block is supported; site/_headers uses no other rules.
function siteHeaders() {
  const headers = {};
  let inBlock = false;
  for (const line of readFileSync(join(SITE, '_headers'), 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      inBlock = line.trim() === '/*';
      continue;
    }
    if (!inBlock) continue;
    const i = line.indexOf(':');
    headers[line.slice(0, i).trim()] = line.slice(i + 1).trim().replaceAll(prodId, devId);
  }
  return headers;
}

function resolve(pathname) {
  const rel = normalize(decodeURIComponent(pathname)).replace(/^[\\/]+/, '');
  const file = join(SITE, rel);
  if (file !== SITE && !file.startsWith(SITE + sep)) return null;
  if (existsSync(file) && statSync(file).isDirectory()) return join(file, 'index.html');
  return file;
}

const handler = (req, res) => {
  const { pathname } = new URL(req.url, dev.origin);
  const file = resolve(pathname);
  if (!file || !existsSync(file) || file.endsWith('_headers')) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, {
    ...siteHeaders(),
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  createReadStream(file).pipe(res);
};

for (const host of ['127.0.0.1', '::1']) {
  createServer(handler).listen(port, host, () => console.log(`listening on ${host}:${port}`));
}
console.log(`open ${dev.origin}/`);
