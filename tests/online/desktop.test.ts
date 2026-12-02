/** Echter Desktop-Test auf einem GitHub-Ubuntu-Runner (CI): virtueller Bildschirm, Bildschirmfoto, Mausklick, Tastatur. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runDesktopProbe } from '../../runner/desktopProbe';

describe('Desktop-Steuerung auf echtem Linux-Runner', () => {
  it.skipIf(process.platform !== 'linux' || !process.env.CI)('startet Xvfb, macht ein Bildschirmfoto und klickt', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-'));
    const lines: string[] = [];
    const report = await runDesktopProbe(dir, (line) => lines.push(line));
    console.log(lines.join('\n'), JSON.stringify(report.capabilities));
    expect(report.capabilities.ready, report.capabilities.missing.join(' ')).toBe(true);
    expect(report.test.ok, report.test.error ?? '').toBe(true);
    expect(report.test.screenshotBytes).toBeGreaterThan(100); // leerer schwarzer Bildschirm komprimiert als PNG auf wenige Hundert Byte
    expect(report.test.clicked).toBe(true);
  }, 600_000);
});
