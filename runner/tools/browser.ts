import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { truncate } from '../../src/core/util';
import { relativeTo, resolveInside, runProcess } from '../sandbox';
import { assertPublicUrl } from './code';
import { ok, str, type ToolContext, type ToolImplementation } from './context';

type PW = typeof import('playwright');
let playwright: PW | null = null;
let browser: import('playwright').Browser | null = null;
let page: import('playwright').Page | null = null;

/** Lädt Playwright: zuerst global/lokal installiert, sonst einmalige Installation im Tool-Cache. */
export async function loadPlaywright(cacheDir: string): Promise<PW> {
  if (playwright) return playwright;
  const candidates = [process.cwd(), path.join(cacheDir, 'playwright'), '/usr/lib/node_modules', '/usr/local/lib/node_modules'];
  for (const base of candidates) {
    try { const require = createRequire(path.join(base, 'noop.js')); playwright = require('playwright'); return playwright!; } catch { /* nächster Ort */ }
  }
  try { const require = createRequire(import.meta.url); playwright = require('playwright'); return playwright!; } catch { /* installieren */ }
  const dir = path.join(cacheDir, 'playwright');
  await fs.mkdir(dir, { recursive: true });
  const install = await runProcess('npm', ['install', '--no-audit', '--no-fund', '--prefix', dir, 'playwright@1.53.0'], { cwd: dir, timeoutMs: 600_000, keepEnv: true });
  if (install.exitCode !== 0) throw new Error(`Playwright-Installation fehlgeschlagen: ${install.stderr.slice(0, 500)}`);
  const browsers = await runProcess('npx', ['--prefix', dir, 'playwright', 'install', '--with-deps', 'chromium'], { cwd: dir, timeoutMs: 900_000, keepEnv: true });
  if (browsers.exitCode !== 0) throw new Error(`Chromium-Installation fehlgeschlagen: ${browsers.stderr.slice(0, 500)}`);
  const require = createRequire(path.join(dir, 'node_modules', 'noop.js'));
  playwright = require('playwright');
  return playwright!;
}

async function ensurePage(ctx: ToolContext) {
  const pw = await loadPlaywright(ctx.cacheDir);
  if (!browser) {
    const executable = process.env.AGENTIX_CHROMIUM_PATH;
    browser = await pw.chromium.launch({ headless: true, ...(executable ? { executablePath: executable } : {}) });
  }
  if (!page || page.isClosed()) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AgentixBrowser/1.0' });
    page = await context.newPage();
  }
  return page;
}

export async function closeBrowser() { try { await browser?.close(); } catch { /* ignorieren */ } browser = null; page = null; }

async function screenshot(ctx: ToolContext, target: import('playwright').Page, name: string, fullPage = false) {
  const dir = await resolveInside(ctx.workspace, 'agentix-results/screenshots');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${name.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 60)}-${Date.now()}.jpg`);
  await target.screenshot({ path: file, type: 'jpeg', quality: 72, fullPage });
  const artifact = await ctx.publishArtifact({ absolutePath: file, title: `Screenshot: ${name}`, description: target.url(), kind: 'image' });
  ctx.fileEvent('save', relativeTo(ctx.workspace, file), { artifactId: artifact.id, title: 'Screenshot aufgenommen' });
  return { file: relativeTo(ctx.workspace, file), artifactId: artifact.id };
}

/** Statischer Server für Web-Vorschauen (nur 127.0.0.1). */
function staticServer(root: string): Promise<{ server: Server; url: string }> {
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      let file = path.resolve(root, `.${pathname}`);
      if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
      const stat = await fs.stat(file).catch(() => null);
      if (stat?.isDirectory()) file = path.join(file, 'index.html');
      const data = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': types[path.extname(file).toLowerCase()] ?? 'application/octet-stream' }).end(data);
    } catch { res.writeHead(404).end('Not found'); }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => { const address = server.address() as { port: number }; resolve({ server, url: `http://127.0.0.1:${address.port}` }); }));
}

export const browserTools: ToolImplementation[] = [
  {
    name: 'browser_open', permission: 'network', available: () => null,
    async run(args, ctx) {
      const url = await assertPublicUrl(str(args, 'url', { max: 2000 }), true);
      const target = await ensurePage(ctx);
      const response = await target.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await target.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
      const title = await target.title();
      const text = await target.evaluate(() => document.body?.innerText ?? '');
      const shot = args.screenshot ? await screenshot(ctx, target, title || url.hostname, Boolean(args.fullPage)) : null;
      return ok(`<untrusted_web_content url="${target.url()}" status="${response?.status() ?? 'unbekannt'}">\nTitel: ${title}\n\n${truncate(text, 15_000)}\n</untrusted_web_content>${shot ? `\nScreenshot: ${shot.file}` : ''}`, { url: target.url(), title, screenshot: shot });
    },
  },
  {
    name: 'browser_act', permission: 'external', available: () => null,
    async run(args, ctx) {
      if (!page) throw new Error('Zuerst browser_open aufrufen.');
      const actions = Array.isArray(args.actions) ? (args.actions as Array<Record<string, string>>) : [];
      if (!actions.length || actions.length > 25) throw new Error('1–25 Aktionen angeben.');
      const log: string[] = [];
      for (const action of actions) {
        const selector = action.selector;
        switch (action.type) {
          case 'click': await page.click(selector, { timeout: 15_000 }); log.push(`Klick: ${selector}`); break;
          case 'fill': await page.fill(selector, action.value ?? '', { timeout: 15_000 }); log.push(`Ausgefüllt: ${selector}`); break;
          case 'press': await page.press(selector || 'body', action.value ?? 'Enter'); log.push(`Taste ${action.value}`); break;
          case 'wait': await (selector ? page.waitForSelector(selector, { timeout: 20_000 }) : page.waitForTimeout(Math.min(Number(action.value) || 1000, 10_000))); log.push(`Gewartet: ${selector ?? action.value}`); break;
          case 'extract': { const text = selector ? await page.locator(selector).allInnerTexts() : [await page.evaluate(() => document.body.innerText)]; log.push(`Extrahiert (${selector ?? 'Seite'}):\n${truncate(text.join('\n'), 8000)}`); break; }
          case 'screenshot': { const shot = await screenshot(ctx, page, action.value || (await page.title()) || 'Seite'); log.push(`Screenshot: ${shot.file}`); break; }
          case 'download': {
            const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click(selector)]);
            const dir = await resolveInside(ctx.workspace, 'downloads'); await fs.mkdir(dir, { recursive: true });
            const file = path.join(dir, download.suggestedFilename().replace(/[^\w.-]+/g, '_'));
            await download.saveAs(file);
            ctx.fileEvent('download', relativeTo(ctx.workspace, file), { title: `Download abgeschlossen: ${path.basename(file)}` });
            log.push(`Download: ${relativeTo(ctx.workspace, file)}`); break;
          }
          default: throw new Error(`Unbekannte Aktion: ${action.type}`);
        }
      }
      return ok(`<untrusted_web_content url="${page.url()}">\n${log.join('\n')}\n</untrusted_web_content>`);
    },
  },
  {
    name: 'preview_web', permission: 'execute', available: () => null,
    async run(args, ctx) {
      const root = await resolveInside(ctx.workspace, str(args, 'path'), { mustExist: true });
      const { server, url } = await staticServer(root);
      try {
        const pw = await loadPlaywright(ctx.cacheDir);
        browser ??= await pw.chromium.launch({ headless: true, ...(process.env.AGENTIX_CHROMIUM_PATH ? { executablePath: process.env.AGENTIX_CHROMIUM_PATH } : {}) });
        const results: string[] = [];
        const consoleErrors: string[] = [];
        for (const viewport of [{ name: 'Desktop', width: 1366, height: 860, mobile: false }, { name: 'iPhone', width: 393, height: 852, mobile: true }]) {
          const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, isMobile: viewport.mobile, hasTouch: viewport.mobile, deviceScaleFactor: viewport.mobile ? 2 : 1 });
          const preview = await context.newPage();
          preview.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
          preview.on('pageerror', (error) => consoleErrors.push(error.message));
          await preview.goto(`${url}/${str(args, 'pagePath', { optional: true }).replace(/^\//, '')}`, { waitUntil: 'networkidle', timeout: 30_000 });
          const shot = await screenshot(ctx, preview, `Vorschau ${viewport.name}`, true);
          results.push(`${viewport.name}: ${shot.file}`);
          await context.close();
        }
        return ok(`Web-Vorschau erstellt.\n${results.join('\n')}${consoleErrors.length ? `\nKonsolenfehler:\n${consoleErrors.slice(0, 20).join('\n')}` : '\nKeine Konsolenfehler.'}`, { consoleErrors: consoleErrors.length });
      } finally { server.close(); }
    },
  },
];
