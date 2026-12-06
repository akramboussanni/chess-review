# Free Review for Chess.com

Unlimited game reviews on chess.com. Stockfish 19 (lite, WASM) runs locally in your browser and the
results are drawn into chess.com's own UI:

- chess.com's **Game Review** button starts it (shift-click for chess.com's own review)
- chess.com's own classification icons on the board (Brilliant, Great, Best, … Miss, Blunder) and in the move list
- best-move arrow, eval bar, win-chance graph, accuracy for both players, counts per class, opening name
- reviews are cached, so reopening a game is instant

Only finished games can be reviewed: the button does nothing during a game in progress.

## Install

Download `free-review.zip` from the [latest release](https://github.com/akramboussanni/chess-review/releases/latest) and unzip it.
In Chrome open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick the unzipped folder.

Or build it yourself:

```
npm install
node build.mjs
```

and load `dist/` the same way.

## How it works

- `src/bridge.js` runs in the page and reads the game from chess.com's board (`wc-chess-board`.game):
  every move with its FENs, the selected move, and its marking API for icons and arrows.
- `src/offscreen.js` hosts the Stockfish worker (MultiPV 2); `src/background.js` relays to it.
- `src/review.js` classifies moves by expected-points loss (win chance from the eval):
  Excellent ≤ 2%, Good ≤ 5%, Inaccuracy ≤ 10%, Mistake ≤ 20%, Blunder above. Great = only good move,
  Brilliant = sound piece sacrifice, Miss = failed to punish the opponent's error, Book from the
  lichess opening list (CC0). Accuracy uses the lichess formula. These are approximations of
  chess.com's (private) model, so numbers won't match theirs exactly.
- Depth: Fast 12 / Normal 15 / Deep 18.

`node test/run.mjs game.pgn 12` runs the classifier on a PGN in node; `node test/e2e.cjs <game url> <ply>`
loads the extension into Playwright's Chromium and screenshots a review.
