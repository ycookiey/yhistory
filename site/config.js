// Extension ID to talk to, per site origin. Kept in sync with the extension keys by test/config.test.mjs.
export const EXTENSION_IDS = {
  'https://history.ycookiey.com': 'dblkgmlkmbaiicnpnidmenmdpgkilmoc',
  'http://localhost:8790': 'cakbdiiakenakdfpjkffdnoacgfkhjjo',
};

export const extensionId = () => EXTENSION_IDS[location.origin];

export const faviconUrl = (id, pageUrl, size = 32) =>
  `chrome-extension://${id}/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=${size}`;
