import { Chess } from 'chess.js';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { classifyGame } from '../src/review.js';
const require = createRequire(import.meta.url);
const book = new Map(Object.entries(JSON.parse(readFileSync('data/book.json','utf8'))));
const pgn = readFileSync(process.argv[2], 'utf8');
const c = new Chess(); c.loadPgn(pgn);
const hist = c.history({ verbose: true });
const moves = hist.map(m => ({ san: m.san, from: m.from, to: m.to, piece: m.piece, promotion: m.promotion, beforeFen: m.before, fen: m.after, color: m.color }));
let handler = null;
const engine = require('stockfish')('lite-single', (line) => handler && handler(line));
const send = (s) => engine.processCommand(s);
await new Promise(r => { handler = l => { if (l === 'readyok') r(); }; send('uci'); send('setoption name MultiPV value 2'); send('isready'); });
function evalFen(fen, depth) { return new Promise(r => { const lines = []; handler = (l) => {
  if (l.startsWith('info') && l.includes(' pv ')) { const t=l.split(' '); const mp=+(t[t.indexOf('multipv')+1]||1); const si=t.indexOf('score'); if (t[si+3]==='lowerbound'||t[si+3]==='upperbound') return; lines[mp-1]={score: t[si+1]==='mate'?{mate:+t[si+2]}:{cp:+t[si+2]}, pv: t.slice(t.indexOf('pv')+1)}; }
  else if (l.startsWith('bestmove')) r({ lines: lines.filter(Boolean) }); };
  send('position fen ' + fen); send('go depth ' + depth); }); }
const fens = [moves[0].beforeFen, ...moves.map(m=>m.fen)];
const evals = []; const t0 = Date.now();
for (const f of fens) { const ch = new Chess(f); if (ch.isCheckmate()) evals.push({terminal:{mate: ch.turn()==='w'?-0.0001:0.0001}, lines:[]}); else if (ch.isGameOver()) evals.push({terminal:{cp:0},lines:[]}); else evals.push(await evalFen(f, +(process.argv[3]||12))); }
const res = classifyGame(moves, evals, book);
console.log('time', ((Date.now()-t0)/1000).toFixed(1)+'s', 'positions', fens.length);
console.log('opening', res.opening, 'accuracy', res.accuracy);
console.log(res.moves.map(m => `${m.ply}.${m.san}:${m.cls}${m.cls!=='Book'&&m.cls!=='BestMove'?'('+(m.loss*100).toFixed(0)+' best '+m.bestSan+')':''}`).join('  '));
process.exit(0);
