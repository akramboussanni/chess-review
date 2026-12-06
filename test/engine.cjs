const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const ext = path.resolve(__dirname, '../dist');
  const ctx = await chromium.launchPersistentContext('', { headless: false, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  const p = await ctx.newPage();
  p.on('console', m => console.log('page:', m.text()));
  await p.goto(`chrome-extension://${id}/manifest.json`);
  const r = await p.evaluate(() => Promise.race([chrome.runtime.sendMessage({ target: 'engine', type: 'eval', fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', depth: 10 }), new Promise(r => setTimeout(() => r('timeout'), 15000))]));
  console.log('result', JSON.stringify(r).slice(0, 300));
  const off = ctx.pages().find(x => x.url().includes('offscreen'));
  console.log('pages', ctx.pages().map(x => x.url()));
  await ctx.close();
})();
