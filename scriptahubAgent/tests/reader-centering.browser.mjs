import assert from 'node:assert/strict';
import {fileURLToPath, pathToFileURL} from 'node:url';

const {chromium} = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright-core');
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_EXECUTABLE});
try {
  const page = await browser.newPage();
  const origin = 'https://reader.test';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/book.html') {
      return route.fulfill({contentType: 'text/html', body: `
        <!doctype html><style>body { margin: 0; font-family: monospace; }
        p { text-align: right; }</style><main><p>Chapter one</p></main>`});
    }
    if (!url.pathname.startsWith('/reader/') && url.pathname !== '/assets/controls.css') return route.abort();
    return route.fulfill({path: fileURLToPath(new URL('../site' + url.pathname, import.meta.url))});
  });
  for (const mode of ['ten-minute', 'full']) {
    await page.goto(origin + '/reader/index.html?mode=' + mode + '&html=/book.html');
    const frame = page.locator('iframe.reader-html-frame');
    const text = page.frameLocator('iframe.reader-html-frame').getByText('Chapter one');
    await text.waitFor({state: 'visible'});
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({width, height: 900});
      const box = await frame.boundingBox();
      const layout = await text.evaluate(p => {
        const rect = document.body.getBoundingClientRect();
        return {center: rect.left + rect.width / 2, overflow: document.documentElement.scrollWidth > innerWidth,
          font: getComputedStyle(p).fontFamily, align: getComputedStyle(p).textAlign};
      });
      assert.ok(Math.abs(box.x + layout.center - width / 2) <= 1, mode + ' at ' + width);
      assert.equal(layout.overflow, false);
      assert.equal(layout.font, 'monospace');
      assert.equal(layout.align, 'right');
    }
  }
} finally {
  await browser.close();
}
