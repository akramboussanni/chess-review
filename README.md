# Free Review for Chess.com

Finished Chess.com games are reviewed locally with Stockfish 19 Lite (WASM), and the results appear in
Chess.com's **native Game Review screen**, including when its normal access check denies the review.

- Chess.com's **Game Review** button opens the native review route and starts a local review.
- Native Overview, accuracy, classification counts, evaluation graph, move list, board icons, best moves,
  and move navigation are populated from the local analysis.
- Reviews are cached, so reopening the same game and depth is instant.
- **Shift-click Game Review** to leave local mode and use Chess.com's stock review flow instead.
- Only finished `live`, `daily`, and `computer` games are supported. No analysis is started during a game.

Positions are evaluated by the extension's Stockfish worker. The extension does not request or retrieve
Chess.com's server-generated review. While local mode is active, Chess.com's review WebSocket is kept
inactive so its authentication/error flow cannot clear the local results.

## Install

Download `free-review.zip` from the [latest release](https://github.com/akramboussanni/chess-review/releases/latest) and unzip it.
In Chrome open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick the unzipped folder.

Or build it yourself:

```
npm install
npm run build
```

and load `dist/` the same way.

## How it works

- `src/bridge.js` reads the finished game and its move FENs from Chess.com's board (`wc-chess-board.game`).
- `src/content.js` coordinates the local review and cache. `src/offscreen.js` hosts the Stockfish worker
  (MultiPV 2), and `src/background.js` relays engine requests.
- `src/native-mapper.js` converts evaluations and classifications into Chess.com's native review model.
- `src/native-review.js` resolves the current analysis bundle's exports, selects the real Review tab,
  and uses Chess.com's own position reducer, move-list decorator, chart loader, and navigation.
- `src/review.js` classifies moves by expected-points loss: Excellent ≤ 2%, Good ≤ 5%, Inaccuracy ≤ 10%,
  Mistake ≤ 20%, Blunder above. Great = only good move, Brilliant = sound piece sacrifice,
  Miss = failed to punish the opponent's error, and Book comes from the Lichess opening list (CC0).
  Accuracy uses the Lichess formula. These are approximations of Chess.com's private model, so values
  will not necessarily match Chess.com's own review.

The default depth is Normal 15; previously saved Fast 12 and Deep 18 settings are honored for cached or
new local reviews. Premium-only fields that local analysis cannot support, such as Chess.com game ratings
and AI-generated takeaways, are left empty.

## Compatibility

Chess.com's native review store is a private interface. The adapter discovers the current module names
instead of hard-coding a hashed bundle, but Chess.com can still change its data contract. If that happens,
the extension shows an initialization error instead of falling back to a fake review panel.

## Checks

```
npm test
npm run test:engine
npm run test:e2e -- https://www.chess.com/game/live/188867542648 20
```

The E2E check loads the rebuilt extension into Playwright's Chromium and verifies the native screen,
move navigation, cached reopen, and absence of Chess.com server-review connections.
