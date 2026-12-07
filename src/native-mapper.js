const NATIVE_CLASS = {
  Brilliant: 'brilliant',
  GreatFind: 'greatFind',
  BestMove: 'best',
  Excellent: 'excellent',
  Good: 'good',
  Book: 'book',
  Inaccuracy: 'inaccuracy',
  Mistake: 'mistake',
  Miss: 'miss',
  Blunder: 'blunder',
  Forced: 'forced',
};

const TALLY_KEYS = [
  'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder', 'forced', 'book',
  'missedMate', 'fasterMate', 'winningToLosing', 'missedWin', 'greatFind', 'tricky', 'miss',
  'critical', 'brilliant', 'blunderGP0', 'missedWinGP0', 'blunderGP1', 'missedWinGP1',
  'blunderGP2', 'missedWinGP2',
];

const emptyTallies = () => Object.fromEntries(TALLY_KEYS.map((key) => [key, 0]));
const emptyCaps = () => ({ all: 0, B: 0, K: 0, N: 0, P: 0, Q: 0, R: 0 });
const negate = (score) => score.mate != null ? { mate: -score.mate } : { cp: -score.cp };

function toWhite(score, fen) {
  return fen.split(' ')[1] === 'b' ? negate(score) : score;
}

function scoreAt(evalPosition, fen) {
  if (!evalPosition) return null;
  const score = evalPosition.terminal || evalPosition.lines?.[0]?.score;
  return score ? toWhite(score, fen) : null;
}

function forMover(score, color) {
  return color === 'w' ? score : negate(score);
}

function cp(score) {
  if (score.mate != null) return score.mate > 0 ? 100000 : -100000;
  return Math.round(score.cp);
}

function nativeMove(moveLan, score, depth, pv) {
  const centipawns = cp(score);
  return {
    depth,
    mateIn: score.mate != null ? Math.round(score.mate) : null,
    moveLan,
    score: centipawns,
    speech: [],
    variationThemes: [],
    coachEmotion: 'idle',
    eval: { cp: centipawns, depth, pv: [...pv] },
  };
}

function makePosition(move, classified, before, after, depth) {
  const beforeScore = forMover(scoreAt(before, move.beforeFen), move.color);
  const afterScore = forMover(scoreAt(after, move.fen), move.color);
  const playedUci = move.from + move.to + (move.promotion || '');
  const bestLine = before.lines?.[0];
  const bestUci = classified.bestUci || bestLine?.pv?.[0] || playedUci;
  const best = nativeMove(bestUci, beforeScore, bestLine?.depth || depth, bestLine?.pv || []);
  const played = nativeMove(playedUci, afterScore, after.lines?.[0]?.depth || depth, after.lines?.[0]?.pv || []);
  const isKeyMoment = classified.loss >= 0.08 || ['Brilliant', 'GreatFind'].includes(classified.cls);

  return {
    playedMove: played,
    bestAlternativeMove: best,
    suggestedMove: best,
    classificationName: NATIVE_CLASS[classified.cls],
    isCriticalPosition: false,
    isKeyMoment,
    scenarios: { isKeyMoment, ...(classified.cls === 'Book' ? { book: 1 } : {}) },
    difference: move.color === 'w' ? cp(beforeScore) - cp(afterScore) : cp(afterScore) - cp(beforeScore),
  };
}

export function toNativeReview({ game, evals, result, depth }) {
  if (!game?.moves?.length || !result?.moves || evals.length !== game.moves.length + 1) {
    throw new Error('Local review data is incomplete');
  }

  const tallies = { white: emptyTallies(), black: emptyTallies() };
  let lastBookMoveIndex = -1;
  const positions = game.moves.map((move, index) => {
    const classified = result.moves[index];
    if (!classified) throw new Error(`Move ${index + 1} has no classification`);
    const side = move.color === 'w' ? 'white' : 'black';
    const classification = NATIVE_CLASS[classified.cls];
    if (!classification) throw new Error(`Unknown move classification: ${classified.cls}`);
    tallies[side][classification] += 1;
    if (classified.cls === 'Book') lastBookMoveIndex = index;
    return makePosition(move, classified, evals[index], evals[index + 1], depth);
  });

  const gameProps = {
    analysisDepth: depth,
    annotatedPgn: '',
    CAPS: {
      white: { ...emptyCaps(), all: result.accuracy.w ?? 0 },
      black: { ...emptyCaps(), all: result.accuracy.b ?? 0 },
    },
    fromSaved: true,
    gameSummary: `Local Stockfish 19 review (depth ${depth})`,
    gameSummaryCoachEmotion: 'idle',
    isBasicAnalysis: false,
    startingFen: game.moves[0].beforeFen,
    takeaways: { white: [], black: [] },
    tallies,
    bookPly: lastBookMoveIndex + 1,
    progress: 1,
  };

  if (result.opening) {
    gameProps.book = {
      code: game.headers?.ECO || '',
      depth: 0,
      moves: '',
      name: result.opening,
      score: 0,
      sdiff: 0,
      url: game.headers?.ECOUrl || '',
    };
  }

  return { gameProps, positions };
}
