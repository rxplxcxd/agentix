// Rendert PNG-Icons (iOS-Homescreen, Android, maskierbar) aus dem SVG-Logo mit Chromium.
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const svg = fs.readFileSync('public/favicon.svg', 'utf8');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [name, size, pad] of [['apple-touch-icon.png', 180, 0], ['icon-192.png', 192, 0], ['icon-512.png', 512, 0], ['maskable-512.png', 512, 0.12]]) {
    await page.setViewportSize({ width: size, height: size });
    const inner = Math.round(size * (1 - pad * 2));
    const body = pad ? `<div style="width:${size}px;height:${size}px;background:#2f5d45;display:grid;place-items:center">${svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `).replace('rx="15"', 'rx="0"')}</div>` : svg.replace('<svg ', `<svg width="${size}" height="${size}" `).replace('rx="15"', name === 'apple-touch-icon.png' ? 'rx="0"' : 'rx="15"');
    await page.setContent(`<html><body style="margin:0;background:transparent">${body}</body></html>`);
    await page.screenshot({ path: `public/icons/${name}`, omitBackground: name !== 'apple-touch-icon.png' });
  }
  await browser.close();
})();
