// Hosts the Stockfish worker. One position at a time, queued.
let worker = null;
let ready = null;
let current = null;
const queue = [];

function boot() {
  if (ready) return ready;
  worker = new Worker('engine/stockfish-19-lite-single.js');
  ready = new Promise((resolve) => {
    const onBoot = (e) => {
      if (e.data === 'uciok') {
        worker.postMessage('setoption name MultiPV value 2');
        worker.postMessage('setoption name Hash value 64');
        worker.postMessage('isready');
      } else if (e.data === 'readyok') {
        worker.removeEventListener('message', onBoot);
        worker.addEventListener('message', onLine);
        resolve();
      }
    };
    worker.addEventListener('message', onBoot);
    worker.postMessage('uci');
  });
  return ready;
}

function parseInfo(line) {
  const t = line.split(' ');
  const get = (k) => { const i = t.indexOf(k); return i >= 0 ? t[i + 1] : null; };
  const depth = +get('depth');
  const multipv = +(get('multipv') || 1);
  const si = t.indexOf('score');
  if (si < 0) return null;
  const kind = t[si + 1];
  const val = +t[si + 2];
  if (t[si + 3] === 'lowerbound' || t[si + 3] === 'upperbound') return null;
  const pi = t.indexOf('pv');
  const pv = pi >= 0 ? t.slice(pi + 1) : [];
  return { depth, multipv, score: kind === 'mate' ? { mate: val } : { cp: val }, pv };
}

function onLine(e) {
  const line = e.data;
  if (!current || typeof line !== 'string') return;
  if (line.startsWith('info') && line.includes(' pv ')) {
    const info = parseInfo(line);
    if (!info) return;
    if (info.depth >= current.depth) current.depth = info.depth, current.lines[info.multipv - 1] = info;
  } else if (line.startsWith('bestmove')) {
    const job = current;
    current = null;
    const lines = job.lines.filter(Boolean).map(({ score, pv, depth }) => ({ score, pv, depth }));
    if (!lines.length) {
      const bm = line.split(' ')[1];
      if (bm && bm !== '(none)') lines.push({ score: { cp: 0 }, pv: [bm], depth: 0 });
    }
    job.resolve({ lines });
    next();
  }
}

function next() {
  if (current || !queue.length) return;
  current = queue.shift();
  current.lines = [];
  current.depth = 0;
  worker.postMessage('position fen ' + current.fen);
  worker.postMessage(current.movetime ? `go depth ${current.targetDepth} movetime ${current.movetime}` : `go depth ${current.targetDepth}`);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  if (msg.type === 'eval') {
    boot().then(() => {
      queue.push({ fen: msg.fen, targetDepth: msg.depth || 14, movetime: msg.movetime || 0, resolve: sendResponse });
      next();
    });
    return true;
  }
  if (msg.type === 'stop') {
    while (queue.length) queue.shift().resolve({ cancelled: true });
    if (current && worker) worker.postMessage('stop');
    sendResponse({ ok: true });
  }
});
