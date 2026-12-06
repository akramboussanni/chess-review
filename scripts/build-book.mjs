// Builds data/book.json (EPD -> opening name) from lichess-org/chess-openings (CC0).
import { readFileSync, writeFileSync } from 'node:fs';
import { Chess } from 'chess.js';
const book = {};
const finals = {};
for (const f of 'abcde') {
  const rows = readFileSync(`data/${f}.tsv`, 'utf8').trim().split('\n').slice(1);
  for (const row of rows) {
    const [, name, pgn] = row.split('\t');
    const c = new Chess();
    const sans = pgn.replace(/\d+\.(\.\.)?/g, ' ').trim().split(/\s+/);
    for (const san of sans) {
      c.move(san);
      const epd = c.fen().split(' ').slice(0, 3).join(' ');
      if (!(epd in book)) book[epd] = name;
    }
    finals[c.fen().split(' ').slice(0, 3).join(' ')] = name;
  }
}
Object.assign(book, finals); // a position's own name wins over a longer line passing through it
writeFileSync('data/book.json', JSON.stringify(book));
console.log(Object.keys(book).length, 'book positions');
