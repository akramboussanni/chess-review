import assert from 'node:assert/strict';
import { toNativeReview } from '../src/native-mapper.js';

const game = {
  id: 'live-1',
  headers: { ECO: 'B20', ECOUrl: 'https://www.chess.com/openings/Sicilian-Defense' },
  moves: [
    { san: 'e4', from: 'e2', to: 'e4', color: 'w', beforeFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1' },
    { san: 'c5', from: 'c7', to: 'c5', color: 'b', beforeFen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', fen: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2' },
  ],
};

const evals = [
  { lines: [{ score: { cp: 20 }, pv: ['e2e4'], depth: 12 }] },
  { lines: [{ score: { cp: 25 }, pv: ['c7c5'], depth: 12 }] },
  { lines: [{ score: { cp: 30 }, pv: ['g1f3'], depth: 12 }] },
];

const result = {
  opening: 'Sicilian Defense',
  accuracy: { w: 95.5, b: 80 },
  moves: [
    { cls: 'Book', loss: 0, bestUci: 'e2e4' },
    { cls: 'Blunder', loss: 0.25, bestUci: 'c7c5' },
  ],
};

const { gameProps, positions } = toNativeReview({ game, evals, result, depth: 12 });
assert.equal(gameProps.CAPS.white.all, 95.5);
assert.equal(gameProps.CAPS.black.all, 80);
assert.equal(gameProps.tallies.white.book, 1);
assert.equal(gameProps.tallies.black.blunder, 1);
assert.equal(gameProps.bookPly, 1);
assert.equal(gameProps.book.name, 'Sicilian Defense');
assert.equal(gameProps.progress, 1);
assert.equal(gameProps.fromSaved, true);

assert.equal(positions.length, 2);
assert.equal(positions[0].classificationName, 'book');
assert.equal(positions[0].playedMove.moveLan, 'e2e4');
assert.equal(positions[0].scenarios.book, 1);
assert.equal(positions[1].classificationName, 'blunder');
assert.equal(positions[1].isKeyMoment, true);
assert.equal(positions[1].playedMove.moveLan, 'c7c5');
assert.equal(positions[1].playedMove.score, -30);
assert.equal(positions[1].bestAlternativeMove.score, 25);
assert.equal(positions[1].difference, -55);
assert.deepEqual(positions[1].bestAlternativeMove.eval.pv, ['c7c5']);

assert.throws(() => toNativeReview({ game, evals: evals.slice(0, 2), result, depth: 12 }), /incomplete/);
console.log('native mapper: ok');
