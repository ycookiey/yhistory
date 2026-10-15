// Prints the extension IDs derived from the production and development keys.
import { extensionIdFromKey, readJson } from './lib.mjs';

console.log(`production  ${extensionIdFromKey(readJson('extension/manifest.json').key)}`);
console.log(`development ${extensionIdFromKey(readJson('scripts/dev-extension.json').key)}`);
