import { classifyGame } from './review.js';
import { Chess } from 'chess.js';
import BOOK_JSON from '../data/book.json';

const TAG = '__freeReview';
const PENDING_KEY = '__freeReviewPending';
const BOOK = new Map(Object.entries(BOOK_JSON));
const DEPTHS = { fast: 12, normal: 15, deep: 18 };

const state = {
  game: null,
  review: null,
  depthKey: 'normal',
};

const toBridge = (cmd, extra = {}) => window.postMessage({ [TAG]: 'content', cmd, ...extra }, location.origin);
const waiters = {};
let requestSequence = 0;

function removeWaiter(evt, waiter) {
  const list = waiters[evt];
  if (!list) return;
  const index = list.indexOf(waiter);
  if (index >= 0) list.splice(index, 1);
}

function ask(cmd, evt, extra = {}, timeout = 3000) {
  return new Promise((resolve) => {
    const requestId = `fr-${Date.now()}-${++requestSequence}`;
    const waiter = { requestId, resolve };
    (waiters[evt] ||= []).push(waiter);
    toBridge(cmd, { ...extra, requestId });
    setTimeout(() => {
      removeWaiter(evt, waiter);
      resolve(null);
    }, timeout);
  });
}

function settleWaiters(data) {
  const events = data.evt === 'nativeError' ? ['nativeReady', 'nativeApplied', 'nativeError'] : [data.evt];
  for (const evt of events) {
    const pending = waiters[evt];
    if (!pending?.length) continue;
    const matching = pending.filter((waiter) => waiter.requestId === data.requestId);
    matching.forEach((waiter) => {
      removeWaiter(evt, waiter);
      waiter.resolve(data);
    });
  }
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.data?.[TAG] !== 'bridge') return;
  const data = event.data;
  settleWaiters(data);
  if (data.evt === 'board') onBoardChanged(data.present);
  if (data.evt === 'nativeError' && state.review?.key === data.key) {
    state.review.error = data.error || 'Native Game Review could not initialize';
    state.review.running = false;
  }
});

async function refreshGame() {
  const response = await ask('getGame', 'game');
  state.game = response?.game || null;
  return state.game;
}

async function onBoardChanged(present) {
  if (!present) {
    state.game = null;
    return;
  }
  await refreshGame();
  if (state.review && state.game?.id !== state.review.id) cancelReview();
}

function engineEval(fen, depth) {
  return chrome.runtime.sendMessage({ target: 'engine', type: 'eval', fen, depth });
}

function terminalScore(fen) {
  const chess = new Chess(fen);
  if (chess.isCheckmate()) return { mate: chess.turn() === 'w' ? -0.0001 : 0.0001 };
  if (chess.isGameOver()) return { cp: 0 };
  return null;
}

function trim(result) {
  return {
    lines: (result.lines || []).slice(0, 2).map((line) => ({
      score: line.score,
      pv: line.pv.slice(0, 6),
      depth: line.depth,
    })),
  };
}

function cancelReview() {
  const review = state.review;
  if (!review) return;
  review.cancelled = true;
  if (review.running) chrome.runtime.sendMessage({ target: 'engine', type: 'stop' }).catch(() => {});
  toBridge('nativeCancel', { key: review.key });
  state.review = null;
}

function pendingReview() {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
  } catch {
    return null;
  }
}

function reviewError(review, error) {
  if (state.review !== review) return;
  review.error = error;
  review.running = false;
  toBridge('nativeError', { key: review.key, error });
}

async function runNativeReview(pending) {
  const depth = DEPTHS[pending.depthKey] || DEPTHS.normal;
  const review = {
    id: pending.id,
    key: pending.key,
    depth,
    evals: [],
    running: true,
    cancelled: false,
    done: 0,
  };
  state.review = review;

  try {
    const ready = await ask('nativeActivate', 'nativeReady', {
      id: pending.id,
      key: pending.key,
      depth,
    }, 30000);
    if (ready?.error) throw new Error(ready.error);
    if (!ready) throw new Error('Chess.com Game Review did not initialize');

    const game = await refreshGame();
    const expectedKey = game ? `r:${game.id}:${depth}:${game.moves.length}` : null;
    if (!game?.over || !game.moves.length || expectedKey !== pending.key) {
      throw new Error('The finished game changed before the local review could start');
    }
    if (review.cancelled) return;

    const fens = [game.moves[0].beforeFen, ...game.moves.map((move) => move.fen)];
    const cached = (await chrome.storage.local.get(pending.key))[pending.key];
    if (cached?.length === fens.length) review.evals = cached;

    for (let index = 0; index < fens.length; index++) {
      if (review.cancelled) return;
      if (review.evals[index]) continue;
      const terminal = terminalScore(fens[index]);
      if (terminal) {
        review.evals[index] = { terminal, lines: [] };
      } else {
        const result = await engineEval(fens[index], depth);
        if (review.cancelled || result?.cancelled) return;
        if (!result || result.error || !result.lines?.length) {
          throw new Error(result?.error || 'Stockfish gave no answer');
        }
        review.evals[index] = trim(result);
      }
      review.done = review.evals.filter(Boolean).length;
      toBridge('nativeProgress', {
        key: review.key,
        depth,
        done: review.done,
        total: fens.length,
      });
    }

    if (review.evals.filter(Boolean).length !== fens.length) throw new Error('Local analysis is incomplete');
    review.running = false;
    const result = classifyGame(game.moves, review.evals, BOOK);
    await chrome.storage.local.set({ [pending.key]: review.evals });

    const applied = await ask('nativeComplete', 'nativeApplied', {
      key: review.key,
      depth,
      game,
      evals: review.evals,
      result,
    }, 30000);
    if (applied?.error) throw new Error(applied.error);
    if (!applied) throw new Error('Chess.com did not accept the local review');
    review.done = fens.length;
  } catch (error) {
    reviewError(review, error.message || String(error));
  }
}

document.addEventListener('click', async (event) => {
  const element = event.target.closest?.('button, a, [role="button"]');
  if (!element || event.button !== 0) return;
  const text = (element.textContent || '').trim().toLowerCase();
  if (!/^(game )?review$|^game review\b/.test(text)) return;

  if (event.shiftKey) {
    localStorage.removeItem(PENDING_KEY);
    return;
  }
  if (!state.game?.over) return;

  event.preventDefault();
  event.stopImmediatePropagation();
  const game = await refreshGame();
  if (!game?.over || !game.moves.length || !game.type || !game.gameId) return;

  const depth = DEPTHS[state.depthKey] || DEPTHS.normal;
  const pending = {
    id: game.id,
    type: game.type,
    gameId: game.gameId,
    depthKey: state.depthKey,
    key: `r:${game.id}:${depth}:${game.moves.length}`,
    createdAt: Date.now(),
  };
  localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  element.closest('.board-modal-container-container, [class*="game-over-modal"]')
    ?.querySelector('[aria-label="Close"], .icon-font-chess.x, button[class*="close"]')?.click();
  location.assign(`/analysis/game/${game.type}/${game.gameId}/review`);
}, true);

chrome.storage.local.get('depthKey').then(({ depthKey }) => {
  if (depthKey in DEPTHS) state.depthKey = depthKey;
  const pending = pendingReview();
  if (pending && location.pathname.startsWith('/analysis/game/')) runNativeReview(pending);
  else toBridge('getGame');
});
