// Builds the page against the mock host and takes screenshots in headless Chrome.
// Usage: node dev/shoot.mjs <outdir> [scenario...]
import { build } from 'esbuild';
import { mkdir, cp } from 'node:fs/promises';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const out = resolve(process.argv[2] ?? 'dev/out');
const only = process.argv.slice(3);
const site = resolve('dev/site');
await mkdir(site, { recursive: true });
await cp('page/index.html', `${site}/index.html`);
await cp('page/style.css', `${site}/style.css`);
await build({
  entryPoints: ['src/page/main.ts'],
  outfile: `${site}/main.js`,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  logLevel: 'warning',
  plugins: [{
    name: 'mock-sdk',
    setup(b) {
      b.onResolve({ filter: /^@openchamber\/sdk$/ }, () => ({ path: resolve('dev/mock-sdk.ts') }));
    },
  }],
});

const scenarios = {
  'dark-home': { q: 'mode=dark', w: 1440, h: 900, home: true },
  'light-home': { q: 'mode=light', w: 1440, h: 900, home: true },
  'dark-home-type': { q: 'mode=dark', w: 1440, h: 900, home: true, act: async (page) => { await page.click('.fchip'); } },
  'dark-home-item': { q: 'mode=dark', w: 1440, h: 900, home: true, act: async (page) => { await page.hover('.lib-row[data-id="art_8"]'); await page.click('.lib-row[data-id="art_8"] .row-more'); } },
  'dark-home-select': { q: 'mode=dark', w: 1440, h: 900, home: true, act: async (page) => { await page.click('.lib-filters .icon-btn'); await page.evaluate(() => [...document.querySelectorAll('.menu-item')].find((b) => b.textContent.includes('Select'))?.click()); await page.click('.lib-row[data-id="art_8"]'); await page.click('.lib-row[data-id="art_2"]'); } },
  'dark-doc': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8' },
  'light-doc': { q: 'mode=light', w: 1440, h: 900, id: 'art_8' },
  'dark-doc-format': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8', act: async (page) => {
    await page.evaluate(() => { const p = document.querySelector('.doc-page p'); const t = p.firstChild; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 33); getSelection().removeAllRanges(); getSelection().addRange(r); });
  } },
  'dark-doc-comment': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8', act: async (page) => {
    await page.evaluate(() => { const p = document.querySelectorAll('.doc-page p')[1]; const t = p.firstChild; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 44); getSelection().removeAllRanges(); getSelection().addRange(r); });
    await new Promise((r) => setTimeout(r, 200));
    await page.evaluate(() => [...document.querySelectorAll('.fmt-btn')].find((b) => b.textContent.includes('Comment'))?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    await new Promise((r) => setTimeout(r, 200));
    await page.keyboard.type('Name the two features we are cutting, so nobody asks again.');
  } },
  'dark-design': { q: 'mode=dark', w: 1440, h: 900, id: 'art_2' },
  'dark-design-select': { q: 'mode=dark', w: 1440, h: 900, id: 'art_2', act: async (page) => {
    await new Promise((r) => setTimeout(r, 600));
    const frame = page.frames().find((f) => f.url().startsWith('blob:'));
    await frame.evaluate(() => document.querySelector('section[data-artboard] h1').click());
  } },
  'dark-design-tweaks': { q: 'mode=dark', w: 1440, h: 900, id: 'art_2', act: async (page) => {
    await new Promise((r) => setTimeout(r, 600));
    await page.evaluate(() => [...document.querySelectorAll('.cv-panel-head button')].find((b) => b.textContent === 'Tweaks')?.click());
    await new Promise((r) => setTimeout(r, 300));
  } },
  'dark-share': { q: 'mode=dark', w: 1440, h: 900, act: async (page) => { await page.evaluate(() => [...document.querySelectorAll('.hdr .btn')].find((b) => b.textContent.includes('Share'))?.click()); } },
  'dark-export': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8', act: async (page) => { await page.click('button[title="Export"]'); } },
  'dark-home-narrow': { q: 'mode=dark', w: 800, h: 900, home: true },
  'dark-preview': { q: 'mode=dark', w: 1440, h: 900 },
  'light-preview': { q: 'mode=light', w: 1440, h: 900 },
  'dark-comments': { q: 'mode=dark', w: 1440, h: 900, tab: 'Comments' },
  'dark-code': { q: 'mode=dark', w: 1440, h: 900, tab: 'Code' },
  'dark-versions': { q: 'mode=dark', w: 1440, h: 900, tab: 'Versions' },
  'dark-agent-closed': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8', act: async (page) => { await page.click('button[title="Hide the agent (A)"]'); } },
  'dark-mid': { q: 'mode=dark', w: 1280, h: 800, id: 'art_8' },
  'dark-chat-permission': { q: 'mode=dark&ask=permission', w: 1440, h: 900, id: 'art_8' },
  'dark-chat-form': { q: 'mode=dark&ask=form', w: 1440, h: 900, id: 'art_8' },
  'dark-chat-models': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8', act: async (page) => { await page.click('.model-btn'); } },
  'dark-chat-switch': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8', act: async (page) => { await page.click('.model-btn'); await page.evaluate(() => [...document.querySelectorAll('.menu-item')].find((b) => b.textContent.includes('Inkling'))?.click()); } },
  'light-chat-form': { q: 'mode=light&ask=form', w: 1440, h: 900, id: 'art_8' },
  'dark-rename-header': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8', act: async (page) => { await page.click('.hdr-title-input'); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.type('Pocket 2.0 brief — v2'); } },
  'dark-rename-row': { q: 'mode=dark', w: 1440, h: 900, home: true, act: async (page) => { await page.hover('.lib-row[data-id="art_8"]'); await page.click('.lib-row[data-id="art_8"] .row-more'); await page.evaluate(() => [...document.querySelectorAll('.menu-item')].find((b) => b.textContent.includes('Rename'))?.click()); await page.keyboard.type('Brief'); } },
  'dark-rename-tab': { q: 'mode=dark', w: 1440, h: 900, id: 'art_8', act: async (page) => { await page.click('button[title="Add tab"]'); } },
  'dark-doc-busy': { q: 'mode=dark&busy', w: 1440, h: 900, id: 'art_8' },
  'check-menu-esc': { q: 'mode=dark', w: 1440, h: 900, act: async (page) => {
    await page.click('button[title="More"]'); await page.keyboard.press('Escape'); await new Promise((r) => setTimeout(r, 200));
    const r = await page.evaluate(() => ({ menuOpen: !!document.querySelector('.menu'), stillOnArtifact: !!document.querySelector('.hdr') }));
    console.log('menu-esc', JSON.stringify(r));
  } },
  'check-design-esc': { q: 'mode=dark', w: 1440, h: 900, id: 'art_2', act: async (page) => {
    await new Promise((r) => setTimeout(r, 500)); await page.keyboard.press('c'); await page.keyboard.press('Escape'); await new Promise((r) => setTimeout(r, 200));
    const r = await page.evaluate(() => ({ stillOnArtifact: !!document.querySelector('.hdr'), selectTool: document.querySelector('.cv-bar .seg button.on')?.getAttribute('title') }));
    console.log('design-esc', JSON.stringify(r));
  } },
  'dark-narrow': { q: 'mode=dark', w: 980, h: 760 },
  'dark-empty': { q: 'mode=dark&empty', w: 1280, h: 800 },
  'dark-setup': { q: 'mode=dark&unconfigured', w: 1280, h: 800 },
  'dark-pick': { q: 'mode=dark', w: 1440, h: 900, pick: true },
  'dark-menu': { q: 'mode=dark', w: 1440, h: 900, act: async (page) => { await page.click('button[title="More"]'); } },
  'dark-dialog': { q: 'mode=dark', w: 1440, h: 900, home: true, act: async (page) => { await page.click('.new-btn'); } },
  'dark-drawer': { q: 'mode=dark', w: 980, h: 760, act: async (page) => { await page.click('#agent-toggle'); } },
  'dark-sent': { q: 'mode=dark', w: 1440, h: 900, pick: true, act: async (page) => {
    await page.evaluate(() => [...document.querySelectorAll('.pick-composer button')].find((b) => b.textContent.includes('Send'))?.click());
    await new Promise((r) => setTimeout(r, 400));
    await page.click('#chat-input'); await page.keyboard.type('Also keep the cards the same height');
  } },
  'dark-queued': { q: 'mode=dark', w: 1440, h: 900, pick: true, act: async (page) => {
    await page.evaluate(() => [...document.querySelectorAll('.pick-composer button')].find((b) => b.textContent.includes('Add to list'))?.click());
    await new Promise((r) => setTimeout(r, 400));
  } },
};
await mkdir(out, { recursive: true });
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const server = createServer(async (req, res) => {
  const file = new URL(req.url, 'http://x').pathname.replace(/^\/+/, '') || 'index.html';
  const data = await readFile(`${site}/${file}`).catch(() => null);
  if (!data) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[file.split('.').pop()] ?? 'application/octet-stream' }).end(data);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--allow-file-access-from-files'] });
const errors = [];
for (const [name, s] of Object.entries(scenarios)) {
  if (only.length && !only.includes(name)) continue;
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name}: ${m.text()}`));
  await page.setViewport({ width: s.w, height: s.h, deviceScaleFactor: 1 });
  await page.goto(`${base}/index.html?${s.q}`);
  await new Promise((r) => setTimeout(r, 1200));
  const target = s.id ?? 'art_1';
  if (!s.home && await page.$(`.lib-row[data-id="${target}"]`)) { await page.click(`.lib-row[data-id="${target}"]`); await new Promise((r) => setTimeout(r, 1300)); }
  if (s.tab) {
    await page.evaluate((t) => [...document.querySelectorAll('[role=tab], .tab')].find((b) => b.textContent.trim().startsWith(t))?.click(), s.tab);
    await new Promise((r) => setTimeout(r, 700));
  }
  if (s.pick) {
    await page.evaluate(() => document.getElementById('pick-btn')?.click());
    await new Promise((r) => setTimeout(r, 200));
    const frame = page.frames().find((f) => f !== page.mainFrame());
    const h3 = frame && (await frame.$('main .card:nth-of-type(4) h3'));
    const box = h3 && (await h3.boundingBox());
    if (box) {
      await page.mouse.click(box.x + 10, box.y + 8);
      await new Promise((r) => setTimeout(r, 300));
      await page.keyboard.type('Show the real dates here: Jan 15, Feb 1, Mar 3');
    }
  }
  if (s.act) { await s.act(page); await new Promise((r) => setTimeout(r, 400)); }
  await page.screenshot({ path: `${out}/${name}.png` });
  await page.close();
}
await browser.close();
server.close();
if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
console.log('screenshots in', out);
