// Debug helper: log in as an existing user and open a Studio URL, printing console output and workers.
import { chromium } from '@playwright/test';
const [, , url, email, out] = process.argv;
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
page.on('console', (m) => !/501|WebSocket|404/.test(m.text()) && console.log(`${m.type()}: ${m.text()}`));
page.on('pageerror', (e) => console.log(`pageerror: ${e.message}\n${e.stack}`));
page.on('worker', (w) => {
  console.log('worker', w.url());
  w.on('console', (m) => console.log('worker console', m.text()));
  setTimeout(async () => {
    try {
      console.log('worker onmessage:', await w.evaluate(() => typeof self.onmessage));
      console.log('worker test:', await w.evaluate(async () => { try { const m = await import('/_next/static/chunks/0z3psysigkvwi.js'); return Object.keys(m).join(','); } catch (e) { return 'ERR ' + e.message; } }));
    } catch (e) { console.log('eval failed', e.message); }
  }, 3000);
});
await page.goto('http://localhost:13007/login');
await page.getByLabel('Email or handle').fill(email);
await page.getByLabel('Password').fill('correct horse battery staple');
await page.getByRole('button', { name: /sign in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
await page.goto(url);
await page.waitForTimeout(6000);
await page.screenshot({ path: out ?? '/tmp/debug.png' });
await browser.close();
