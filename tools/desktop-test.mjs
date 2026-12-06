// Desktop smoke test: runs Samwall in headless Chromium against a real NVR.
// Chromium is started with web security off to mimic a Tizen widget (which ignores CORS for <access origin="*">).
// Usage: node desktop-test.mjs <nvr-url> <cred-file: username=/password= lines> [cookie|bearer] [outdir]
import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, extname } from 'node:path';
import { homedir } from 'node:os';

const [url, credFile, mode = 'bearer', out = '/tmp/samwall-test'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const creds = Object.fromEntries(readFileSync(credFile, 'utf8').split('\n')
  .filter(l => /^(username|password)=/.test(l)).map(l => [l.split('=')[0], l.slice(l.indexOf('=') + 1)]));

// Static server for the app
const root = new URL('..', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const srv = createServer((req, res) => {
  const p = join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  let body;
  try { body = readFileSync(p); } catch { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[extname(p)] || 'application/octet-stream' }); res.end(body);
}).listen(0);
const port = srv.address().port;

let token = '';
if (mode === 'bearer') {
  const r = await fetch(url + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-TOKEN': '1' },
    body: JSON.stringify({ user: creds.username, password: creds.password }) });
  token = (r.headers.get('set-cookie') || '').match(/frigate_token=([^;]+)/)?.[1] || '';
  console.log('bearer token obtained:', !!token);
}
const source = { id: 'test', type: 'auto', url, user: mode === 'cookie' ? creds.username : '', pass: mode === 'cookie' ? creds.password : '', token };

const browser = await chromium.launch({
  executablePath: join(homedir(), '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'),
  args: ['--disable-web-security', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream']
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
page.on('console', m => { const t = m.text(); if (t.startsWith('[samwall]')) console.log(' ', t.replace(/Bearer \S+/g, 'Bearer …')); });
page.on('pageerror', e => console.log('  PAGE ERROR', e.message));
await page.addInitScript(s => { if (!localStorage.getItem('camwall.v1')) localStorage.setItem('camwall.v1', JSON.stringify({ sources: [s] })); }, source);
await page.goto(`http://localhost:${port}/index.html`);

await page.waitForSelector('#grid-screen:not([hidden]), #setup-screen:not([hidden])', { timeout: 30000 });
await page.waitForTimeout(6000);
console.log('grid status:', await page.textContent('#grid-status').catch(() => '(no grid)'));
console.log('tiles:', await page.$$eval('.tile', ts => ts.map(t => t.querySelector('.label').textContent + (t.classList.contains('offline') ? ' [offline]' : '') + (t.querySelector('img').src ? ' [img]' : ''))));
await page.screenshot({ path: join(out, 'grid.png') });

// D-pad: right then OK opens the 2nd camera fullscreen
await page.keyboard.press('ArrowRight');
await page.keyboard.press('Enter');
await page.waitForTimeout(14000);
console.log('fullscreen:', await page.textContent('#full-name'), '|', await page.textContent('#full-mode'));
await page.screenshot({ path: join(out, 'full.png') });

await page.keyboard.press('Escape');
await page.waitForTimeout(500);
await page.keyboard.press('KeyZ'); // no-op
await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 405, bubbles: true })));
await page.waitForFunction(() => /Recent log/.test(document.getElementById('diag-log').textContent), null, { timeout: 90000 }).catch(() => {});
console.log('--- diagnostics\n' + (await page.textContent('#diag-log')).split('Recent log:')[0]);
await page.screenshot({ path: join(out, 'diag.png') });
await browser.close();
srv.close();
