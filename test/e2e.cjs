// Loads dist/ into Chrome for Testing, opens a finished chess.com game, clicks Game Review, screenshots.
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const ext = path.resolve(__dirname, '../dist');
  const ctx = await chromium.launchPersistentContext('/private/tmp/claude-501/s/702169016068/scratchpad/fr-profile', {
    headless: false, viewport: { width: 1400, height: 900 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  const logs = [];
  page.on('console', m => { if (/error|freeReview|fr-/i.test(m.text()) && m.type() === 'error') logs.push(m.text().slice(0, 200)); });
  await page.goto(process.argv[2], { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('wc-chess-board', { timeout: 30000 });
  await page.waitForTimeout(4000);
  console.log('panel before any click:', await page.locator('.fr-panel').count());
  for (const t of ['Reject All', 'Reject all', 'Decline']) { const b = page.getByRole('button', { name: t }); if (await b.count()) { await b.first().click().catch(()=>{}); } }
  await page.screenshot({ path: 'test/shot-before.png' }); console.log('candidates', await page.evaluate(() => [...document.querySelectorAll('button,a')].filter(e => /review/i.test(e.textContent)).map(e => e.tagName + ':' + e.textContent.trim().slice(0,40))));
  const btn = page.locator('button:has-text("Game Review"), a:has-text("Game Review")').last();
  await btn.click();
  const t0 = Date.now();
  await page.waitForFunction(() => !document.querySelector('.fr-progress'), null, { timeout: 180000 }).catch(() => {});
  console.log('review took', ((Date.now() - t0) / 1000).toFixed(1), 's');
  await page.locator('.fr-panel [data-act="view"]').count() && 0; await page.screenshot({ path: 'test/shot-overview.png' }); console.log('summary:', (await page.locator('.fr-table').innerText()).replace(/\s+/g,' '));
  // step to a specific ply
  const ply = +(process.argv[3] || 20);
  for (let k = 0; k < ply; k++) { await page.locator('.fr-panel [data-act="next"]').click(); await page.waitForTimeout(40); }
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'test/shot-ply.png' });
  console.log('panel text:', (await page.locator('.fr-panel').innerText()).replace(/\s+/g, ' ').slice(0, 500));
  console.log('icons harvested:', await page.locator('.fr-panel .fr-icon svg').count(), 'fallbacks:', await page.locator('.fr-icon-fallback').count());
  console.log('move list icons:', await page.locator('.fr-ml-icon').count());
  console.log('errors:', logs.slice(0, 10));
  await ctx.close();
})().catch(e => { console.error(e); process.exit(1); });
