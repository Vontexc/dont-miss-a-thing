// Renders the extension's icons into public/icon from the SVGs here:
//   node tools/icons/render.mjs
// Needs Playwright's Chromium (npx playwright install chromium).
import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const out = (size) => fileURLToPath(new URL(`../../public/icon/${size}.png`, import.meta.url));
const SOURCES = { 16: 'toolbar.svg', 32: 'toolbar.svg', 48: 'icon.svg', 96: 'icon.svg', 128: 'icon.svg' };

const browser = await chromium.launch();
try {
  for (const [size, file] of Object.entries(SOURCES)) {
    const page = await browser.newPage({ viewport: { width: Number(size), height: Number(size) }, deviceScaleFactor: 1 });
    const svg = readFileSync(here(file), 'utf8').replace('<svg ', `<svg width="${size}" height="${size}" `);
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
    writeFileSync(out(size), await page.locator('svg').screenshot({ omitBackground: true }));
    await page.close();
    console.log(`icon/${size}.png from ${file}`);
  }
} finally {
  await browser.close();
}
