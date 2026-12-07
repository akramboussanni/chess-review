// Runs in the page's own world so it can talk to chess.com's board (`wc-chess-board`.game).
// Talks to the extension's content script over window.postMessage.
(() => {
  const TAG = '__freeReview';
  const send = (msg) => window.postMessage({ [TAG]: 'bridge', ...msg }, location.origin);
  const board = () => document.querySelector('wc-chess-board');
  const game = () => board()?.game || null;

  function readGame() {
    const g = game();
    if (!g) return null;
    const line = (g.getRawLines?.() || [])[0] || [];
    const moves = line.map((n) => ({
      san: n.san,
      from: n.from,
      to: n.to,
      piece: n.piece,
      promotion: (/=([QRBN])/.exec(n.san) || [])[1]?.toLowerCase(),
      beforeFen: n.beforeFen,
      fen: n.fen,
      color: n.color === 1 ? 'w' : 'b',
    }));
    let headers = {};
    try { headers = g.getHeaders?.() || {}; } catch {}
    let over = false;
    try { over = !!g.isGameOver?.(); } catch {}
    const result = headers.Result;
    if (result && result !== '*') over = true;
    const startFen = moves[0]?.beforeFen || g.getFEN?.();
    const m = location.pathname.match(/\/(?:analysis\/)?game\/(live|daily|computer)\/(\d+)/);
    const id = m ? `${m[1]}-${m[2]}` : 'pos-' + hash(startFen + moves.map((x) => x.san).join(' '));
    let flipped = false;
    try { flipped = g.getPlayingAs?.() === 2 || board().classList.contains('flipped'); } catch {}
    return { id, type: m?.[1], gameId: m?.[2], moves, over, headers, startFen, flipped };
  }

  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  function currentPly() {
    const g = game();
    if (!g) return null;
    const n = g.getSelectedNode?.();
    if (!n) return 0;
    if (n.ids && n.ids.line !== 0) return null; // inside a variation
    return n.ply ?? 0;
  }

  function harvestIcons(types) {
    const g = game();
    const b = board();
    if (!g || !b) return {};
    const saved = g.getMarkings?.();
    const out = {};
    for (const t of types) {
      g.markings.removeAll();
      g.markings.addOne({ type: 'effect', data: { square: 'a1', type: t } });
      const svg = b.querySelector('.effect svg');
      if (svg && svg.innerHTML.trim()) out[t] = svg.outerHTML;
    }
    g.markings.removeAll();
    restore(g, saved);
    return out;
  }

  function restore(g, saved) {
    if (!saved) return;
    for (const type of ['arrow', 'square', 'effect']) {
      for (const m of Object.values(saved[type] || {})) {
        const data = type === 'arrow' ? { from: m.from, to: m.to, color: m.color }
          : type === 'square' ? { square: m.square, color: m.color }
          : { square: m.square, type: m.type };
        try { g.markings.addOne({ type, data }); } catch {}
      }
    }
  }

  function mark({ effects = [], arrows = [] }) {
    const g = game();
    if (!g) return;
    g.markings.removeAll();
    for (const a of arrows) g.markings.addOne({ type: 'arrow', data: a });
    for (const e of effects) g.markings.addOne({ type: 'effect', data: e });
  }

  function gotoPly(ply) {
    const g = game();
    if (!g) return;
    if (ply <= 0) {
      try { g.selectLineStart?.(); return; } catch {}
    }
    const el = document.querySelector(`[data-node="0-${ply - 1}"] .node-highlight-content`) ||
      document.querySelector(`[data-node="0-${ply - 1}"]`);
    if (el) el.click();
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.[TAG] !== 'content') return;
    const { cmd } = e.data;
    try {
      if (cmd === 'getGame') send({ evt: 'game', game: readGame(), requestId: e.data.requestId });
      else if (cmd === 'icons') send({ evt: 'icons', icons: harvestIcons(e.data.types), requestId: e.data.requestId });
      else if (cmd === 'mark') mark(e.data);
      else if (cmd === 'clear') game()?.markings.removeAll();
      else if (cmd === 'goto') gotoPly(e.data.ply);
    } catch (err) {
      send({ evt: 'error', error: String(err) });
    }
  });

  // Announce the board and every change of the selected move.
  let lastPly = undefined;
  let lastKey = '';
  setInterval(() => {
    const g = game();
    if (!g) { if (lastKey) { lastKey = ''; send({ evt: 'board', present: false }); } return; }
    let key = '';
    try {
      const line = (g.getRawLines?.() || [])[0] || [];
      key = location.pathname + '|' + line.length + '|' + (g.getHeaders?.().Result || '');
    } catch {}
    if (key !== lastKey) { lastKey = key; send({ evt: 'board', present: true }); }
    const ply = currentPly();
    if (ply !== lastPly) { lastPly = ply; send({ evt: 'ply', ply }); }
  }, 150);
})();
