// Runs yfuzzy off the main thread. Messages in: load / upsert / remove / search. Out: hits / done.
/* global createFuzzyCore, yfuzzy */
importScripts('/yfuzzy.min.js', '/fuzzy-core.js');

const core = createFuzzyCore(yfuzzy);
let latest = 0;
let warming = 0;

// Builds chunk indexes while idle so the first search does not pay for them.
function warm(token) {
  if (token !== warming) return;
  let n = 0;
  const step = () => {
    if (token !== warming || !core.warm(n++)) return;
    setTimeout(step, 0);
  };
  step();
}

function run(seq, query) {
  const steps = core.search(query);
  const step = () => {
    if (seq !== latest) return;
    const { value, done } = steps.next();
    if (done) {
      postMessage({ type: 'done', seq });
      return;
    }
    if (value.length) postMessage({ type: 'hits', seq, hits: value });
    setTimeout(step, 0);
  };
  step();
}

self.onmessage = ({ data }) => {
  switch (data.type) {
    case 'load':
      core.load(data.items);
      warm(++warming);
      break;
    case 'upsert':
      core.upsert(data.items);
      break;
    case 'remove':
      core.removeUrls(data.urls);
      break;
    case 'search':
      latest = data.seq;
      run(data.seq, data.query);
      break;
  }
};
