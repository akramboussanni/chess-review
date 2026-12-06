// Turns engine evaluations into chess.com-style move classifications and accuracy.
// Pure logic: no DOM, no chrome.*, so it runs in node for tests too.
import { Chess } from 'chess.js';

const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// Win chance for white, 0..1, from a white-POV score.
export function winChance(score) {
  if (score.mate != null) return score.mate > 0 ? 1 : 0;
  const cp = Math.max(-2000, Math.min(2000, score.cp));
  return 1 / (1 + Math.exp(-0.00368208 * cp));
}

// Engine lines are from the side to move; flip to white POV.
export function toWhite(score, fen) {
  const black = fen.split(' ')[1] === 'b';
  if (!black) return score;
  return score.mate != null ? { mate: -score.mate } : { cp: -score.cp };
}

export function material(fen, color) {
  let total = 0;
  for (const ch of fen.split(' ')[0]) {
    const lower = ch.toLowerCase();
    if (!(lower in VALUES)) continue;
    const isWhite = ch !== lower;
    if ((color === 'w') === isWhite) total += VALUES[lower];
  }
  return total;
}

// Board, side, castling only: chess.com always writes an en-passant square, chess.js only when legal.
export const epd = (fen) => fen.split(' ').slice(0, 3).join(' ');

export function uciToSan(fen, uci) {
  try {
    const c = new Chess(fen);
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    return m ? m.san : uci;
  } catch {
    return uci;
  }
}

function legalCount(fen) {
  try { return new Chess(fen).moves().length; } catch { return 99; }
}

// Material for `color` after playing `uci` from `fen` and then `pv` plies.
function materialAfterLine(fen, moves, color) {
  try {
    const c = new Chess(fen);
    for (const u of moves) {
      if (!u) break;
      const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
      if (!m) break;
    }
    return material(c.fen(), color) - material(c.fen(), color === 'w' ? 'b' : 'w');
  } catch {
    return null;
  }
}

/**
 * moves: [{ san, from, to, promotion?, beforeFen, fen, color: 'w'|'b' }]
 * evals: evals[i] is the analysis of the position BEFORE move i (i = 0..n),
 *        evals[n] is the final position. Each: { lines: [{ score, pv: [uci...] }] } with scores
 *        from the side to move, or { terminal: { mate|cp } } for game-over positions.
 * book: Map(epd -> opening name)
 */
export function classifyGame(moves, evals, book = new Map()) {
  const out = [];
  let inBook = true;
  let opening = null;

  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    const before = evals[i];
    const after = evals[i + 1];
    if (!before || !after) { out.push(null); continue; }

    const color = mv.color;
    const sign = (w) => (color === 'w' ? w : 1 - w);
    const best = before.lines[0];
    const second = before.lines[1];
    const bestScore = toWhite(best.score, mv.beforeFen);
    const afterScore = after.terminal ? after.terminal : toWhite(after.lines[0].score, mv.fen);
    const wpBest = sign(winChance(bestScore));
    const wpAfter = sign(winChance(afterScore));
    const loss = Math.max(0, wpBest - wpAfter);
    const playedUci = mv.from + mv.to + (mv.promotion || '');
    const isBest = best.pv[0] === playedUci || loss < 0.0005;

    let cls;
    const name = book.get(epd(mv.fen));
    if (inBook && name) {
      cls = 'Book';
      opening = name;
    } else {
      inBook = false;
      if (legalCount(mv.beforeFen) === 1) cls = 'Forced';
      else if (isBest) cls = 'BestMove';
      else if (loss <= 0.02) cls = 'Excellent';
      else if (loss <= 0.05) cls = 'Good';
      else if (loss <= 0.10) cls = 'Inaccuracy';
      else if (loss <= 0.20) cls = 'Mistake';
      else cls = 'Blunder';

      // Great: the only move that keeps the result; the next best is much worse.
      const recapture = i > 0 && mv.san.includes('x') && moves[i - 1].to === mv.to && moves[i - 1].san.includes('x');
      if (cls === 'BestMove' && second && !recapture) {
        const wpSecond = sign(winChance(toWhite(second.score, mv.beforeFen)));
        if (wpBest - wpSecond >= 0.12 && wpBest < 0.97 && wpAfter > 0.3) cls = 'GreatFind';
      }

      // Brilliant: a real material sacrifice that is still (near) best and not in a lost/won-anyway spot.
      if ((cls === 'BestMove' || cls === 'GreatFind' || cls === 'Excellent') && mv.piece !== 'p') {
        const reply = after.lines?.[0]?.pv || [];
        const startBal = material(mv.beforeFen, color) - material(mv.beforeFen, color === 'w' ? 'b' : 'w');
        const bal2 = materialAfterLine(mv.beforeFen, [playedUci, reply[0], reply[1]], color);
        const bal4 = materialAfterLine(mv.beforeFen, [playedUci, reply[0], reply[1], reply[2], reply[3]], color);
        const sac = bal2 != null && bal4 != null && Math.max(bal2, bal4) - startBal <= -2;
        if (sac && wpAfter >= 0.5 && wpBest <= 0.95 && sign(winChance(toWhite(before.lines[0].score, mv.beforeFen))) > 0.35) {
          cls = 'Brilliant';
        }
      }

      // Miss: the opponent just erred and this move failed to cash in, without making things worse
      // than before their error.
      const prev = out[i - 1];
      if ((cls === 'Mistake' || cls === 'Blunder' || cls === 'Inaccuracy') && prev &&
          ['Mistake', 'Blunder', 'Miss', 'Inaccuracy'].includes(prev.cls) && loss >= 0.08) {
        const wpBeforeTheirError = 1 - prev.wpBefore; // their wpBest, from our side
        if (wpAfter >= wpBeforeTheirError - 0.03) cls = 'Miss';
      }
    }

    const bestUci = best.pv[0];
    out.push({
      ply: i + 1,
      san: mv.san,
      color,
      cls,
      loss,
      wpBefore: wpBest,
      wpAfter,
      whiteScore: afterScore,
      bestUci,
      bestSan: bestUci ? uciToSan(mv.beforeFen, bestUci) : null,
      opening: cls === 'Book' ? opening : null,
    });
  }

  return { moves: out, opening, accuracy: accuracy(out) };
}

// Lichess-style accuracy: per-move accuracy from win% drop, blended harmonic + weighted mean.
export function accuracy(classified) {
  const res = {};
  for (const color of ['w', 'b']) {
    const accs = [];
    const weights = [];
    classified.forEach((m) => {
      if (!m || m.color !== color) return;
      const drop = Math.max(0, (m.wpBefore - m.wpAfter) * 100);
      const a = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669));
      accs.push(a);
      // Volatility weight: positions in play count more than dead-won/lost ones.
      const w = Math.max(0.5, Math.min(12, 25 * Math.min(m.wpBefore, 1 - m.wpBefore) ));
      weights.push(w);
    });
    if (!accs.length) { res[color] = null; continue; }
    const wsum = weights.reduce((s, x) => s + x, 0);
    const weighted = accs.reduce((s, a, k) => s + a * weights[k], 0) / wsum;
    const harmonic = accs.length / accs.reduce((s, a) => s + 1 / Math.max(a, 1), 0);
    res[color] = Math.round(((weighted + harmonic) / 2) * 10) / 10;
  }
  return res;
}

export const CLASS_ORDER = ['Brilliant', 'GreatFind', 'BestMove', 'Excellent', 'Good', 'Book', 'Inaccuracy', 'Mistake', 'Miss', 'Blunder'];
export const CLASS_LABEL = {
  Brilliant: 'Brilliant', GreatFind: 'Great', BestMove: 'Best', Excellent: 'Excellent', Good: 'Good',
  Book: 'Book', Inaccuracy: 'Inaccuracy', Mistake: 'Mistake', Miss: 'Miss', Blunder: 'Blunder', Forced: 'Forced',
};
export const CLASS_COLOR = {
  Brilliant: '#26c2a3', GreatFind: '#749bbf', BestMove: '#81b64c', Excellent: '#81b64c', Good: '#95b776',
  Book: '#d5a47d', Inaccuracy: '#f7c631', Mistake: '#ffa459', Miss: '#ff7769', Blunder: '#fa412d', Forced: '#97af8b',
};
