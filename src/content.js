// Isolated-world content script: runs the review and draws it into chess.com's page.
import { classifyGame, winChance, toWhite, CLASS_ORDER, CLASS_LABEL, CLASS_COLOR } from './review.js';
import { Chess } from 'chess.js';
import BOOK_JSON from '../data/book.json';

const TAG = '__freeReview';
const BOOK = new Map(Object.entries(BOOK_JSON));
const DEPTHS = { fast: 12, normal: 15, deep: 18 };
const ICON_TYPES = [...CLASS_ORDER, 'Forced'];
const FALLBACK_GLYPH = {
  Brilliant: '!!', GreatFind: '!', BestMove: '★', Excellent: '👍', Good: '✓', Book: '📖',
  Inaccuracy: '?!', Mistake: '?', Miss: '✗', Blunder: '??', Forced: '→',
};
const PHRASE = {
  Brilliant: 'is brilliant', GreatFind: 'is a great move', BestMove: 'is best', Excellent: 'is excellent',
  Good: 'is good', Book: 'is a book move', Inaccuracy: 'is an inaccuracy', Mistake: 'is a mistake',
  Miss: 'is a miss', Blunder: 'is a blunder', Forced: 'is forced',
};

const state = {
  game: null,        // from the bridge
  ply: 0,
  icons: {},
  review: null,      // { id, depth, evals[], result, running, cancelled }
  showBest: true,
  view: 'summary',   // 'summary' | 'moves'
  depthKey: 'normal',
  panel: null,
  evalBar: null,
};

// ---------- bridge ----------
const toBridge = (cmd, extra = {}) => window.postMessage({ [TAG]: 'content', cmd, ...extra }, location.origin);
const waiters = {};
function ask(cmd, evt, extra) {
  return new Promise((resolve) => {
    (waiters[evt] ||= []).push(resolve);
    toBridge(cmd, extra);
    setTimeout(() => resolve(null), 3000);
  });
}

window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.[TAG] !== 'bridge') return;
  const d = e.data;
  const pending = waiters[d.evt];
  if (pending?.length) pending.splice(0).forEach((fn) => fn(d));
  if (d.evt === 'board') onBoardChanged(d.present);
  if (d.evt === 'ply') onPly(d.ply);
});

async function refreshGame() {
  const res = await ask('getGame', 'game');
  state.game = res?.game || null;
  return state.game;
}

async function onBoardChanged(present) {
  if (!present) { state.game = null; return; }
  const prevId = state.game?.id;
  await refreshGame();
  if (state.review && state.game?.id !== prevId && state.review.id !== state.game?.id) closeReview();
}

// ---------- engine ----------
function engineEval(fen, depth) {
  return chrome.runtime.sendMessage({ target: 'engine', type: 'eval', fen, depth });
}

function terminalScore(fen) {
  const c = new Chess(fen);
  if (c.isCheckmate()) return { mate: c.turn() === 'w' ? -0.0001 : 0.0001 };
  if (c.isGameOver()) return { cp: 0 };
  return null;
}

function trim(r) {
  return { lines: (r.lines || []).slice(0, 2).map((l) => ({ score: l.score, pv: l.pv.slice(0, 6) })) };
}

async function runReview() {
  const g = await refreshGame();
  if (!g || !g.over || !g.moves.length) return;
  const depth = DEPTHS[state.depthKey];
  const key = `r:${g.id}:${depth}:${g.moves.length}`;
  const review = { id: g.id, depth, key, evals: [], result: null, running: true, cancelled: false, done: 0 };
  state.review = review;
  openPanel();
  await loadIcons();

  const cached = (await chrome.storage.local.get(key))[key];
  const fens = [g.moves[0].beforeFen, ...g.moves.map((m) => m.fen)];
  if (cached?.length === fens.length) review.evals = cached;

  render();
  for (let i = 0; i < fens.length; i++) {
    if (review.cancelled) return;
    if (review.evals[i]) continue;
    const term = terminalScore(fens[i]);
    if (term) review.evals[i] = { terminal: term, lines: [] };
    else {
      const r = await engineEval(fens[i], depth);
      if (review.cancelled || r?.cancelled) return;
      if (!r || r.error || !r.lines?.length) { review.error = r?.error || 'Engine gave no answer'; break; }
      review.evals[i] = trim(r);
    }
    review.done = review.evals.filter(Boolean).length;
    recompute();
    render();
  }
  review.running = false;
  if (!review.error) chrome.storage.local.set({ [key]: review.evals });
  recompute();
  render();
}

function recompute() {
  const r = state.review;
  if (!r || !state.game) return;
  r.result = classifyGame(state.game.moves, r.evals, BOOK);
}

function closeReview() {
  if (state.review) {
    state.review.cancelled = true;
    if (state.review.running) chrome.runtime.sendMessage({ target: 'engine', type: 'stop' }).catch(() => {});
  }
  state.review = null;
  state.panel?.remove();
  state.panel = null;
  state.evalBar?.remove();
  state.evalBar = null;
  document.querySelectorAll('.fr-ml-icon').forEach((n) => n.remove());
  document.documentElement.classList.remove('fr-open');
  toBridge('clear');
}

async function loadIcons() {
  if (Object.keys(state.icons).length) return;
  const res = await ask('icons', 'icons', { types: ICON_TYPES });
  state.icons = res?.icons || {};
}

function icon(cls, size = 18) {
  const svg = state.icons[cls];
  if (svg) return `<span class="fr-icon" style="width:${size}px;height:${size}px">${svg}</span>`;
  return `<span class="fr-icon fr-icon-fallback" style="width:${size}px;height:${size}px;background:${CLASS_COLOR[cls]}">${FALLBACK_GLYPH[cls] || ''}</span>`;
}

// ---------- hooking chess.com's own Game Review buttons ----------
document.addEventListener('click', (e) => {
  if (e.shiftKey || e.button !== 0) return; // shift-click: chess.com's own review
  const el = e.target.closest?.('button, a, [role="button"]');
  if (!el || el.closest('.fr-panel')) return;
  const text = (el.textContent || '').trim().toLowerCase();
  if (!/^(game )?review$|^game review\b/.test(text)) return;
  if (!state.game?.over) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  // Close chess.com's game-over modal if the button sat in it.
  el.closest('.board-modal-container-container, [class*="game-over-modal"]')?.querySelector('[aria-label="Close"], .icon-font-chess.x, button[class*="close"]')?.click();
  if (!state.review || state.review.id !== state.game.id) runReview();
}, true);

// ---------- ply / board markings ----------
function onPly(ply) {
  if (ply == null) return;
  const changed = ply !== state.ply;
  state.ply = ply;
  if (!state.review) return;
  if (changed && ply > 0 && state.review.result && !state.review.running) state.view = 'moves';
  drawBoard();
  render();
}

function moveAt(ply) {
  return state.review?.result?.moves?.[ply - 1] || null;
}

function drawBoard() {
  const m = moveAt(state.ply);
  const mv = state.game?.moves[state.ply - 1];
  const effects = [];
  const arrows = [];
  if (m && mv) {
    effects.push({ square: mv.to, type: m.cls });
    if (state.showBest && m.bestUci && !['BestMove', 'Brilliant', 'GreatFind', 'Book', 'Forced'].includes(m.cls) && m.loss > 0.0005) {
      arrows.push({ from: m.bestUci.slice(0, 2), to: m.bestUci.slice(2, 4), color: '#96bc4b' });
    }
  }
  toBridge('mark', { effects, arrows });
  updateEvalBar();
}

function scoreAtPly(ply) {
  const r = state.review;
  const ev = r?.evals?.[ply];
  if (!ev || !state.game) return null;
  const fen = ply === 0 ? state.game.moves[0].beforeFen : state.game.moves[ply - 1].fen;
  if (ev.terminal) return ev.terminal;
  return toWhite(ev.lines[0].score, fen);
}

function fmt(score) {
  if (!score) return '';
  if (score.mate != null) {
    const n = Math.round(Math.abs(score.mate));
    return n === 0 ? (score.mate > 0 ? '1-0' : '0-1') : `${score.mate > 0 ? '' : '-'}M${n}`;
  }
  const v = score.cp / 100;
  return (v > 0 ? '+' : '') + v.toFixed(Math.abs(v) >= 10 ? 0 : 1);
}

function updateEvalBar() {
  const host = document.querySelector('wc-chess-board');
  if (!host) return;
  if (!state.evalBar || !state.evalBar.isConnected) {
    state.evalBar = document.createElement('div');
    state.evalBar.className = 'fr-evalbar';
    state.evalBar.innerHTML = '<div class="fr-evalbar-white"></div><span class="fr-evalbar-num"></span>';
    document.body.appendChild(state.evalBar);
  }
  const rect = host.getBoundingClientRect();
  Object.assign(state.evalBar.style, {
    top: `${rect.top + window.scrollY}px`, left: `${rect.left + window.scrollX - 26}px`, height: `${rect.height}px`,
  });
  const flipped = host.classList.contains('flipped');
  state.evalBar.classList.toggle('fr-flipped', flipped);
  const s = scoreAtPly(state.ply);
  const w = s ? winChance(s) : 0.5;
  state.evalBar.querySelector('.fr-evalbar-white').style.height = `${(w * 100).toFixed(1)}%`;
  const num = state.evalBar.querySelector('.fr-evalbar-num');
  num.textContent = s ? fmt(s).replace(/^\+/, '') : '';
  num.classList.toggle('fr-num-white', w >= 0.5);
}
window.addEventListener('resize', () => state.review && updateEvalBar());
window.addEventListener('scroll', () => state.review && updateEvalBar(), { passive: true });

// ---------- move list icons ----------
let mlTimer = null;
function paintMoveList() {
  const moves = state.review?.result?.moves;
  if (!moves) return;
  moves.forEach((m, i) => {
    if (!m) return;
    const node = document.querySelector(`[data-node="0-${i}"] .node-highlight-content`) ||
      document.querySelector(`[data-node="0-${i}"]`);
    if (!node) return;
    let tag = node.querySelector(':scope > .fr-ml-icon');
    if (tag?.dataset.cls === m.cls) return;
    tag?.remove();
    if (['BestMove', 'Excellent', 'Good', 'Book', 'Forced'].includes(m.cls)) return; // keep the list calm, like chess.com
    tag = document.createElement('span');
    tag.className = 'fr-ml-icon';
    tag.dataset.cls = m.cls;
    tag.innerHTML = icon(m.cls, 16);
    node.prepend(tag);
  });
}
new MutationObserver(() => {
  if (!state.review?.result) return;
  clearTimeout(mlTimer);
  mlTimer = setTimeout(paintMoveList, 120);
}).observe(document.documentElement, { childList: true, subtree: true });

// ---------- panel ----------
function openPanel() {
  if (state.panel?.isConnected) return;
  const sidebar = document.querySelector('#board-layout-sidebar');
  const panel = document.createElement('section');
  panel.className = 'fr-panel';
  panel.addEventListener('click', onPanelClick);
  if (sidebar) sidebar.prepend(panel);
  else { panel.classList.add('fr-floating'); document.body.appendChild(panel); }
  state.panel = panel;
  document.documentElement.classList.add('fr-open');
}

function onPanelClick(e) {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  if (act === 'close') closeReview();
  else if (act === 'prev') step(-1);
  else if (act === 'next') step(1);
  else if (act === 'start') toBridge('goto', { ply: 0 });
  else if (act === 'end') toBridge('goto', { ply: state.game.moves.length });
  else if (act === 'goto') toBridge('goto', { ply: +t.dataset.ply });
  else if (act === 'view') { state.view = state.view === 'summary' ? 'moves' : 'summary'; render(); }
  else if (act === 'best') { state.showBest = !state.showBest; drawBoard(); render(); }
  else if (act === 'depth') {
    state.depthKey = t.dataset.depth;
    chrome.storage.local.set({ depthKey: state.depthKey });
    if (state.review) { state.review.cancelled = true; chrome.runtime.sendMessage({ target: 'engine', type: 'stop' }).catch(() => {}); }
    runReview();
  } else if (act === 'next-key') {
    const cls = t.dataset.cls;
    const color = t.dataset.color;
    const moves = state.review?.result?.moves || [];
    const after = moves.find((m) => m && m.cls === cls && m.color === color && m.ply > state.ply) ||
      moves.find((m) => m && m.cls === cls && m.color === color);
    if (after) toBridge('goto', { ply: after.ply });
  }
}

// Move first, let the bridge's poll confirm: fast clicks never repeat a ply.
function step(d) {
  const ply = Math.max(0, Math.min(state.game.moves.length, state.ply + d));
  if (ply === state.ply) return;
  toBridge('goto', { ply });
  onPly(ply);
}

function graphSvg() {
  const r = state.review;
  const n = state.game.moves.length;
  const W = 300, H = 64;
  const pts = [];
  for (let p = 0; p <= n; p++) {
    const s = scoreAtPly(p);
    if (!s) break;
    pts.push([(p / n) * W, H - winChance(s) * H]);
  }
  if (pts.length < 2) return `<svg class="fr-graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><rect width="${W}" height="${H}" fill="#403d39"/></svg>`;
  const path = `M0,${H} ` + pts.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`).join(' ') + ` L${pts.at(-1)[0].toFixed(1)},${H} Z`;
  const dots = (r.result?.moves || []).filter((m) => m && ['Blunder', 'Mistake', 'Miss', 'Brilliant', 'GreatFind'].includes(m.cls))
    .map((m) => {
      const pt = pts[m.ply];
      return pt ? `<circle cx="${pt[0].toFixed(1)}" cy="${pt[1].toFixed(1)}" r="2.6" fill="${CLASS_COLOR[m.cls]}"/>` : '';
    }).join('');
  const cx = (state.ply / n) * W;
  return `<svg class="fr-graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" data-act="graph">
    <rect width="${W}" height="${H}" fill="#403d39"/>
    <path d="${path}" fill="#ffffff"/>
    <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#8b8987" stroke-width="0.5"/>
    <line x1="${cx}" x2="${cx}" y1="0" y2="${H}" stroke="#81b64c" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
    ${dots}
  </svg>`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function render() {
  const panel = state.panel;
  const r = state.review;
  const g = state.game;
  if (!panel || !r || !g) return;
  const res = r.result;
  const total = g.moves.length + 1;
  const h = g.headers || {};
  const acc = res?.accuracy || {};
  const counts = { w: {}, b: {} };
  (res?.moves || []).forEach((m) => { if (m) counts[m.color][m.cls] = (counts[m.color][m.cls] || 0) + 1; });

  const m = moveAt(state.ply);
  const scoreNow = scoreAtPly(state.ply);
  let coach;
  if (state.ply === 0) {
    coach = `<div class="fr-coach-text">${r.running ? 'Analyzing your game…' : 'Step through the game to see each move.'}</div>`;
  } else if (!m) {
    coach = `<div class="fr-coach-text">Analyzing this move…</div>`;
  } else {
    const better = m.bestSan && m.cls !== 'Book' && m.cls !== 'Forced' && !['BestMove', 'Brilliant', 'GreatFind'].includes(m.cls) && m.loss > 0.0005
      ? `<div class="fr-coach-sub">Best was <b>${esc(m.bestSan)}</b></div>` : '';
    const opening = m.opening ? `<div class="fr-coach-sub">${esc(m.opening)}</div>` : '';
    coach = `<div class="fr-coach-head">${icon(m.cls, 22)}<span style="color:${CLASS_COLOR[m.cls]}">${esc(m.san)} ${PHRASE[m.cls]}</span><span class="fr-coach-eval">${fmt(scoreNow)}</span></div>${opening}${better}`;
  }

  const rows = CLASS_ORDER.map((cls) => `
    <div class="fr-row">
      <button class="fr-count" data-act="next-key" data-cls="${cls}" data-color="w" style="color:${CLASS_COLOR[cls]}">${counts.w[cls] || 0}</button>
      <span class="fr-row-label">${icon(cls, 18)}<span>${CLASS_LABEL[cls]}</span></span>
      <button class="fr-count" data-act="next-key" data-cls="${cls}" data-color="b" style="color:${CLASS_COLOR[cls]}">${counts.b[cls] || 0}</button>
    </div>`).join('');

  const progress = r.running
    ? `<div class="fr-progress"><div style="width:${((r.done / total) * 100).toFixed(1)}%"></div></div><div class="fr-progress-label">Analyzing… ${r.done}/${total}</div>` : '';
  const err = r.error ? `<div class="fr-error">${esc(r.error)}</div>` : '';

  const summary = state.view === 'summary' || r.running;
  panel.classList.toggle('fr-compact', !summary);
  panel.innerHTML = `
    <header class="fr-head">
      <span class="fr-title">${icon('BestMove', 20)} Game Review</span>
      <span class="fr-depths">${Object.keys(DEPTHS).map((k) => `<button data-act="depth" data-depth="${k}" class="${k === state.depthKey ? 'on' : ''}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</span>
      <button class="fr-x" data-act="close" title="Close">✕</button>
    </header>
    ${progress}${err}
    <div class="fr-coach">${coach}</div>
    ${graphSvg()}
    ${summary ? `<div class="fr-players">
      <div class="fr-player"><span class="fr-name">${esc(h.White || 'White')}</span><span class="fr-acc fr-acc-w">${acc.w != null ? acc.w.toFixed(1) : '–'}</span></div>
      <div class="fr-acc-label">Accuracy</div>
      <div class="fr-player"><span class="fr-name">${esc(h.Black || 'Black')}</span><span class="fr-acc fr-acc-b">${acc.b != null ? acc.b.toFixed(1) : '–'}</span></div>
    </div>
    <div class="fr-table">${rows}</div>
    ${res?.opening ? `<div class="fr-opening">${icon('Book', 16)} ${esc(res.opening)}</div>` : ''}` : ''}
    <footer class="fr-nav">
      <button data-act="start" title="Start">⏮</button>
      <button data-act="prev" title="Previous">◀</button>
      <button data-act="next" title="Next">▶</button>
      <button data-act="end" title="End">⏭</button>
      <button data-act="view" title="Summary">${summary ? 'Moves' : 'Summary'}</button>
      <button data-act="best" class="${state.showBest ? 'on' : ''}" title="Show the best move on the board">Best</button>
    </footer>`;

  const graph = panel.querySelector('.fr-graph');
  graph?.addEventListener('click', (e) => {
    const box = graph.getBoundingClientRect();
    const ply = Math.round(((e.clientX - box.left) / box.width) * g.moves.length);
    toBridge('goto', { ply: Math.max(0, Math.min(g.moves.length, ply)) });
  });
  paintMoveList();
  if (state.ply > 0 && moveAt(state.ply)) drawBoard();
  else updateEvalBar();
}

chrome.storage.local.get('depthKey').then(({ depthKey }) => { if (depthKey in DEPTHS) state.depthKey = depthKey; });
toBridge('getGame');
