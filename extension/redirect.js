// Replaces the browser's history page by moving to the site allowed in the manifest.
// The query and hash are kept so the site can read them (e.g. a search term).
const pattern = chrome.runtime.getManifest().externally_connectable.matches[0];
const base = pattern.replace(/\*$/, '');
location.replace(base + location.search + location.hash);
