import { createBridge } from './bridge.js';

const manifest = chrome.runtime.getManifest();

createBridge({
  api: chrome,
  patterns: manifest.externally_connectable?.matches ?? [],
  version: manifest.version,
}).install();
