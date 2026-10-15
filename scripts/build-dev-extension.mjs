// Builds extension-dev/: a copy of extension/ that accepts the local dev server instead of the production site.
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, devManifest, extensionIdFromKey, readJson } from './lib.mjs';

const out = join(ROOT, 'extension-dev');
const dev = readJson('scripts/dev-extension.json');
const manifest = devManifest(readJson('extension/manifest.json'), dev);

rmSync(out, { recursive: true, force: true });
cpSync(join(ROOT, 'extension'), out, { recursive: true });
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`built ${out}`);
console.log(`id    ${extensionIdFromKey(dev.key)}`);
console.log(`allow ${manifest.externally_connectable.matches.join(', ')}`);
