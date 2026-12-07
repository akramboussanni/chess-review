import { toNativeReview } from './native-mapper.js';

(() => {
  const TAG = '__freeReview';
  const PENDING_KEY = '__freeReviewPending';
  const REVIEW_SOCKET = /^(?:wss?:\/\/)?analysis\.chess\.com(?::\d+)?\/v2\/game-review/;
  const NativeWebSocket = window.WebSocket;
  let active = false;
  let activeReviewKey = null;
  let bootPromise = null;
  let statusNode = null;

  class IdleReviewSocket {
    constructor(url) {
      this.url = String(url);
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.extensions = '';
      this.protocol = '';
      this.binaryType = 'blob';
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
    }
    send() {}
    close() { this.readyState = 3; }
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() { return true; }
  }

  function PatchedWebSocket(url, protocols) {
    if (active && REVIEW_SOCKET.test(String(url))) return new IdleReviewSocket(url);
    return protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
  }
  PatchedWebSocket.prototype = NativeWebSocket.prototype;
  Object.setPrototypeOf(PatchedWebSocket, NativeWebSocket);
  window.WebSocket = PatchedWebSocket;

  const send = (msg) => window.postMessage({ [TAG]: 'bridge', ...msg }, location.origin);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function currentGame() {
    const match = location.pathname.match(/\/analysis\/game\/(live|daily|computer)\/(\d+)/);
    return match ? { type: match[1], gameId: match[2], id: `${match[1]}-${match[2]}` } : null;
  }

  function pendingReview() {
    try {
      const pending = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
      const current = currentGame();
      return current && pending?.id === current.id ? pending : null;
    } catch {
      return null;
    }
  }

  function showStatus(message, isError = false) {
    if (!statusNode) {
      statusNode = document.createElement('div');
      statusNode.className = 'fr-native-status';
      statusNode.setAttribute('role', 'status');
      (document.body || document.documentElement).appendChild(statusNode);
    }
    statusNode.textContent = message;
    statusNode.classList.toggle('fr-native-error', isError);
  }

  function hideStatus() {
    statusNode?.remove();
    statusNode = null;
  }

  function dismissIntro() {
    if (!active) return;
    const intro = document.querySelector('#first-time-modal');
    [...(intro?.querySelectorAll('button') || [])]
      .find((button) => /^(ok|got it)$/i.test(button.textContent.trim()))?.click();
  }

  new MutationObserver(dismissIntro).observe(document.documentElement, { childList: true, subtree: true });

  async function waitFor(test, timeout = 30000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const value = test();
      if (value) return value;
      await wait(100);
    }
    throw new Error('Timed out waiting for Chess.com Game Review');
  }

  function analysisEntryUrl() {
    const urls = [
      ...[...document.scripts].map((script) => script.src),
      ...performance.getEntriesByType('resource').map((entry) => entry.name),
    ];
    return urls.find((url) => /\/client-packages\/analysis\/[^/]+\/analysis\.js(?:\?|$)/.test(url));
  }

  function exportName(importBody, localName) {
    const escaped = localName.replace(/[$]/g, '\\$');
    const match = importBody.match(new RegExp(`(?:^|,)\\s*([\\w$]+)\\s+as\\s+${escaped}\\s*(?:,|$)`));
    if (match) return match[1];
    if (importBody.split(',').some((part) => part.trim() === localName)) return localName;
    throw new Error(`Chess.com no longer exports ${localName} to its analysis client`);
  }

  function sharedExportName(exportBody, localName) {
    const escaped = localName.replace(/[$]/g, '\\$');
    const match = exportBody.match(new RegExp(`(?:^|,)\\s*${escaped}\\s+as\\s+([\\w$]+)\\s*(?:,|$)`));
    if (match) return match[1];
    if (exportBody.split(',').some((part) => part.trim() === localName)) return localName;
    throw new Error(`Chess.com no longer exports ${localName} from its review module`);
  }

  async function loadNativeApi() {
    const entryUrl = await waitFor(analysisEntryUrl);
    const response = await fetch(entryUrl);
    if (!response.ok) throw new Error(`Could not read Chess.com's analysis module (${response.status})`);
    const source = await response.text();
    const shared = source.match(/import\{([\s\S]*?)\}from["'](\.\/shared\.eager\.[^"']+)["']/);
    if (!shared) throw new Error('Chess.com changed its Game Review module layout');
    const [, imports, sharedPath] = shared;
    const names = Object.fromEntries(['Nf', 'Et', 'Qs', 'iu', 'F', 'g', 'iy', 'Ac']
      .map((name) => [name, exportName(imports, name)]));
    const sharedUrl = new URL(sharedPath, entryUrl).href;
    const sharedResponse = await fetch(sharedUrl);
    if (!sharedResponse.ok) throw new Error(`Could not read Chess.com's review module (${sharedResponse.status})`);
    const sharedSource = await sharedResponse.text();
    const exportStart = sharedSource.lastIndexOf('export{');
    const exportEnd = sharedSource.indexOf('}', exportStart);
    if (exportStart < 0 || exportEnd < 0) throw new Error('Chess.com changed its review module exports');
    const exports = sharedSource.slice(exportStart + 7, exportEnd);
    for (const name of ['TH', 'd3', 'mW', 'lI']) names[name] = sharedExportName(exports, name);
    const module = await import(sharedUrl);

    const stream = module[names.mW];
    const streamEvents = module[names.lI];
    const emit = stream.emit;
    stream.emit = function (type, ...args) {
      if (active && [streamEvents.Events.AnalysisStream, streamEvents.Events.CAPSStream].includes(type)) return;
      return emit.call(this, type, ...args);
    };

    return {
      store: module[names.Nf](),
      assign: module[names.Et],
      FreshState: module[names.Qs],
      selectTab: module[names.iu],
      tabs: module[names.F],
      global: module[names.g],
      reducePosition: module[names.TH],
      decorateMoves: module[names.d3],
      charts: module[names.iy],
      chartsEvents: module[names.Ac],
    };
  }

  async function boot(depth) {
    showStatus('Preparing local Game Review…');
    const api = await loadNativeApi();
    await waitFor(() => {
      const game = document.querySelector('wc-chess-board')?.game;
      return game?.getRawLines?.()[0]?.length ? game : null;
    });
    dismissIntro();
    api.selectTab(api.tabs.Tabs.Review);
    await wait(500);
    api.assign(api.store, {
      analysisDepth: depth,
      fromSaved: true,
      gameSummary: 'Analyzing locally with Stockfish…',
      progress: 0,
    });
    hideStatus();
    return api;
  }

  function startBoot(depth) {
    if (!bootPromise) {
      bootPromise = boot(depth).catch((error) => {
        showStatus(error.message || String(error), true);
        throw error;
      });
    }
    return bootPromise;
  }

  function matches(key) {
    return active && key === activeReviewKey;
  }

  async function applyReview(data) {
    const api = await startBoot(data.depth);
    const game = document.querySelector('wc-chess-board')?.game;
    const nodes = game?.getRawLines?.()[0] || [];
    const { gameProps, positions } = toNativeReview(data);
    if (nodes.length !== positions.length) throw new Error('The reviewed game no longer matches the open analysis board');

    api.assign(api.store, new api.FreshState());
    api.assign(api.store, gameProps);
    positions.forEach((position, index) => {
      api.reducePosition({ node: nodes[index], next: positions[index + 1], position });
    });
    if (api.store.positions.length !== nodes.length) {
      throw new Error(`Chess.com accepted ${api.store.positions.length} of ${nodes.length} reviewed moves`);
    }

    api.global.gameReviewPage = 'overview';
    api.store.progress = 1;
    api.decorateMoves({});
    api.charts.emit(api.chartsEvents.Events.ToggleCharts, { value: true });
    game.selectLineStart();
    hideStatus();
    await wait(100);
    return api.store.positions.length;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.[TAG] !== 'content') return;
    const data = event.data;
    const { cmd, requestId } = data;

    if (cmd === 'nativeActivate') {
      active = true;
      activeReviewKey = data.key;
      startBoot(data.depth)
        .then(() => send({ evt: 'nativeReady', requestId, key: data.key }))
        .catch((error) => send({ evt: 'nativeError', requestId, key: data.key, error: error.message || String(error) }));
      return;
    }

    if (cmd === 'nativeProgress') {
      if (!matches(data.key)) return;
      startBoot(data.depth).then((api) => {
        if (!matches(data.key)) return;
        api.assign(api.store, {
          analysisDepth: data.depth,
          fromSaved: true,
          gameSummary: `Analyzing locally with Stockfish… ${data.done}/${data.total}`,
          progress: Math.min(0.99, data.done / data.total),
        });
      }).catch(() => {});
      return;
    }

    if (cmd === 'nativeComplete') {
      if (!matches(data.key)) return;
      applyReview(data)
        .then((count) => send({ evt: 'nativeApplied', requestId, key: data.key, count }))
        .catch((error) => {
          showStatus(error.message || String(error), true);
          send({ evt: 'nativeError', requestId, key: data.key, error: error.message || String(error) });
        });
      return;
    }

    if (cmd === 'nativeError') {
      if (matches(data.key)) showStatus(data.error || 'Local review failed', true);
      return;
    }

    if (cmd === 'nativeCancel') {
      active = false;
      activeReviewKey = null;
      bootPromise = null;
      hideStatus();
    }
  });

  if (pendingReview()) active = true;
})();
