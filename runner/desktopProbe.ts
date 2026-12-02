/**
 * Worker-Aufgabe „desktop-probe“: prüft die Desktop-Fähigkeiten der Umgebung tatsächlich (nicht nur Programme
 * vorhanden, sondern Bildschirm starten, Bildschirmfoto, Mausklick). Fehlende Linux-Pakete werden auf Wegwerf-
 * Runnern mit sudo (GitHub Actions) installiert – kostenlos, nur in der kurzlebigen VM.
 */
import { probeDesktop, XvfbBackend, type DesktopCapabilities } from './desktop';
import { runProcess } from './sandbox';

export interface DesktopProbeReport { capabilities: DesktopCapabilities; installed: string[]; test: { ok: boolean; screenshotBytes: number; clicked: boolean; error: string | null }; at: string; worker: string }

export async function runDesktopProbe(cacheDir: string, log: (line: string) => void): Promise<DesktopProbeReport> {
  const exec = (command: string, args: string[], options?: { env?: Record<string, string>; timeoutMs?: number }) => runProcess(command, args, { cwd: cacheDir, timeoutMs: options?.timeoutMs ?? 10_000, env: options?.env ? { ...(process.env as Record<string, string>), ...options.env } : undefined, keepEnv: true });
  let capabilities = await probeDesktop(exec);
  const installed: string[] = [];
  // AGENTIX_DESKTOP_INSTALL=0: nur prüfen, nichts installieren (Tests, Umgebungen ohne Paketinstallation).
  if (!capabilities.ready && process.platform === 'linux' && process.env.AGENTIX_DESKTOP_INSTALL !== '0' && (await exec('sudo', ['-n', 'true']).catch(() => ({ exitCode: 1 }))).exitCode === 0) {
    const packages = [!capabilities.xvfb && 'xvfb', !capabilities.xdotool && 'xdotool', !capabilities.screenshot && 'imagemagick'].filter(Boolean) as string[];
    log(`Desktop: installiere ${packages.join(', ')} im Wegwerf-Runner …`);
    await exec('sudo', ['apt-get', 'update', '-qq'], { timeoutMs: 180_000 });
    const result = await exec('sudo', ['apt-get', 'install', '-y', '-qq', ...packages], { timeoutMs: 300_000 });
    if (result.exitCode === 0) installed.push(...packages);
    capabilities = await probeDesktop(exec);
  }
  const test = { ok: false, screenshotBytes: 0, clicked: false, error: null as string | null };
  if (capabilities.ready && capabilities.backend === 'xvfb') {
    const backend = new XvfbBackend(exec, { tmpDir: cacheDir });
    try {
      await backend.start();
      test.screenshotBytes = (await backend.screenshot()).length;
      await backend.click(100, 100); test.clicked = true;
      test.ok = test.screenshotBytes > 100;
    } catch (error) { test.error = error instanceof Error ? error.message : String(error); }
    finally { await backend.stop(); }
  } else test.error = capabilities.missing.join(' ') || 'Kein unterstütztes Desktop-Backend.';
  log(`Desktop-Test: ${test.ok ? `ok (Bildschirmfoto ${test.screenshotBytes} B, Klick ok)` : `nicht möglich – ${test.error}`}`);
  return { capabilities, installed, test, at: new Date().toISOString(), worker: process.env.GITHUB_ACTIONS === 'true' ? `GitHub Actions ${process.env.RUNNER_OS ?? ''}`.trim() : `${process.platform} ${process.arch}` };
}
