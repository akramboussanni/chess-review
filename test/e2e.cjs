const { chromium } = require('playwright');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const extension = path.resolve(__dirname, '../dist');
  const profile = mkdtempSync(path.join(tmpdir(), 'free-review-e2e-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 1400, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });

  try {
    let serviceWorker = context.serviceWorkers()[0];
    if (!serviceWorker) serviceWorker = await context.waitForEvent('serviceworker');
    const extensionId = serviceWorker.url().split('/')[2];
    const setup = await context.newPage();
    await setup.goto(`chrome-extension://${extensionId}/manifest.json`);
    await setup.evaluate(() => chrome.storage.local.set({ depthKey: 'fast' }));
    await setup.close();

    const page = context.pages()[0] || await context.newPage();
    const errors = [];
    const reviewSockets = [];
    const analysisRequests = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('websocket', (socket) => {
      if (socket.url().includes('analysis.chess.com') && socket.url().includes('game-review')) {
        reviewSockets.push(socket.url());
      }
    });
    page.on('request', (request) => {
      if (/\/callback\/analysis\/(?:game|user)/.test(request.url())) analysisRequests.push(request.url());
    });

    const gameUrl = process.argv[2] || 'https://www.chess.com/game/live/188867542648';
    const ply = Number(process.argv[3] || 20);
    await page.goto(gameUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('wc-chess-board', { state: 'attached', timeout: 30000 });
    await page.waitForTimeout(3000);
    for (const name of ['Reject All', 'Reject all', 'Decline']) {
      const button = page.getByRole('button', { name });
      if (await button.count()) await button.first().click().catch(() => {});
    }

    await page.locator('a:has-text("Game Review"), button:has-text("Game Review")').last().click();
    await page.waitForURL(/\/analysis\/game\/(live|daily|computer)\/\d+\/review/, { timeout: 30000 });
    const startReview = page.getByRole('button', { name: 'Start Review', exact: true });
    try {
      await startReview.waitFor({ state: 'visible', timeout: Number(process.env.FR_E2E_TIMEOUT || 180000) });
    } catch (error) {
      await page.screenshot({ path: 'test/native-failure.png' });
      console.log('failure URL:', page.url());
      console.log('failure text:', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 3000));
      console.log('pending:', await page.evaluate(() => localStorage.getItem('__freeReviewPending')));
      console.log('page errors:', errors);
      console.log('analysis requests:', analysisRequests);
      throw error;
    }

    assert.equal(await page.locator('.fr-panel').count(), 0, 'custom panel must not render');
    const sidebar = page.locator('#board-layout-sidebar');
    await page.waitForFunction(() => document.querySelector('#board-layout-sidebar')?.innerText.includes('Local Stockfish 19'));
    const overview = await sidebar.innerText();
    assert.match(overview, /Local Stockfish 19/);
    assert.match(overview, /Accuracy/);
    assert.match(overview, /Brilliant/);
    assert.match(overview, /Blunder/);
    assert.ok(await sidebar.locator('svg').count() > 0, 'native evaluation graph should render');
    await page.screenshot({ path: 'test/native-overview.png' });

    await startReview.click();
    const next = page.getByRole('button', { name: 'Next Move', exact: true });
    await next.waitFor({ state: 'visible' });
    for (let index = 0; index < ply; index++) {
      await next.click();
      await page.waitForTimeout(40);
    }
    await page.waitForTimeout(600);
    assert.match(await sidebar.innerText(), /Best|Brilliant|Great|Book|Excellent|Good|Inaccuracy|Mistake|Miss|Blunder/);
    assert.ok(await page.locator('wc-chess-board .effect svg').count() > 0, 'native board classification icon should render');
    await page.screenshot({ path: 'test/native-move.png' });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Start Review', exact: true }).waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#board-layout-sidebar')?.innerText.includes('Local Stockfish 19'));
    assert.match(await sidebar.innerText(), /Local Stockfish 19/);
    assert.equal(reviewSockets.length, 0, 'local review must not open Chess.com analysis sockets');
    assert.equal(analysisRequests.filter((url) => url.includes('/user/allowed')).length, 0, 'local review must not call Chess.com access/analysis callbacks');

    console.log('native e2e: ok');
    console.log('overview:', overview.replace(/\s+/g, ' ').slice(0, 700));
    console.log('page errors:', errors.slice(0, 10));
  } finally {
    await context.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
