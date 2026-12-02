/**
 * Desktop-Steuerung (Computer Use) – modulare Grundlage.
 *
 * Schichten:
 *  1. DesktopBackend: Bildschirmfoto, Maus, Tastatur, Programme starten – je Plattform austauschbar.
 *     Umgesetzt: XvfbBackend (virtueller Linux-Bildschirm, isoliert, z. B. auf kostenlosen GitHub-Ubuntu-Runnern).
 *     Vorbereitet (Schnittstelle): Windows (PowerShell/UIAutomation), macOS (screencapture/cliclick).
 *  2. Erkennung (probeDesktop): was die Umgebung tatsächlich kann – nichts wird angenommen.
 *  3. Agentenwerkzeuge folgen erst, wenn zusätzlich ein kostenloses Vision-Modell verfügbar ist (Bild → Entscheidung).
 *
 * Sicherheit: nur innerhalb des Workers (kurzlebige VM bzw. eigener Container), nie auf dem Rechner des Nutzers ohne
 * dessen ausdrückliche Einrichtung; Eingaben sind auf den virtuellen Bildschirm begrenzt.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ProcessResult } from './sandbox';

export type Exec = (command: string, args: string[], options?: { env?: Record<string, string>; timeoutMs?: number }) => Promise<Pick<ProcessResult, 'exitCode' | 'stdout' | 'stderr'>>;

export interface DesktopCapabilities {
  platform: NodeJS.Platform;
  backend: 'xvfb' | 'x11' | 'windows' | 'macos' | null;
  xvfb: boolean; xdotool: boolean; screenshot: string | null; display: string | null;
  gpu: string | null; blender: string | null; unreal: string | null; ramGb: number; cpus: number;
  /** Bereit für Bildschirm + Maus + Tastatur. */
  ready: boolean;
  /** Was für eine vollständige Desktop-Steuerung fehlt (verständlich). */
  missing: string[];
  checkedAt: string;
}

const has = async (exec: Exec, command: string) => (await exec('sh', ['-c', `command -v ${command}`]).catch(() => ({ exitCode: 1, stdout: '', stderr: '' }))).exitCode === 0;

export async function probeDesktop(exec: Exec, env: NodeJS.ProcessEnv = process.env): Promise<DesktopCapabilities> {
  const platform = process.platform;
  const base = { platform, ramGb: Math.round(os.totalmem() / 1024 ** 3), cpus: os.cpus().length, checkedAt: new Date().toISOString(), unreal: env.UE_ROOT ?? null };
  if (platform !== 'linux') {
    return { ...base, backend: platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : null, xvfb: false, xdotool: false, screenshot: null, display: null, gpu: null, blender: null, ready: false, missing: [`Backend für ${platform} ist vorbereitet, aber noch nicht umgesetzt.`] };
  }
  const [xvfb, xdotool, importTool, scrot, nvidia, blender] = await Promise.all([has(exec, 'Xvfb'), has(exec, 'xdotool'), has(exec, 'import'), has(exec, 'scrot'), exec('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader']).catch(() => null), has(exec, 'blender')]);
  const screenshot = importTool ? 'import' : scrot ? 'scrot' : null;
  const display = env.DISPLAY ?? null;
  const missing: string[] = [];
  if (!xvfb && !display) missing.push('Kein Bildschirm: Xvfb fehlt (apt-get install xvfb).');
  if (!xdotool) missing.push('Maus/Tastatur: xdotool fehlt (apt-get install xdotool).');
  if (!screenshot) missing.push('Bildschirmfoto: ImageMagick oder scrot fehlt (apt-get install imagemagick).');
  return {
    ...base, backend: display ? 'x11' : xvfb ? 'xvfb' : null, xvfb, xdotool, screenshot, display,
    gpu: nvidia && nvidia.exitCode === 0 ? nvidia.stdout.trim().split('\n')[0] || null : null,
    blender: blender ? 'blender (System)' : null, ready: missing.length === 0, missing,
  };
}

export interface DesktopBackend {
  readonly kind: string;
  start(): Promise<void>;
  screenshot(): Promise<Buffer>;
  move(x: number, y: number): Promise<void>;
  click(x: number, y: number, button?: 'left' | 'right' | 'middle', double?: boolean): Promise<void>;
  type(text: string): Promise<void>;
  key(combo: string): Promise<void>;
  scroll(direction: 'up' | 'down', amount?: number): Promise<void>;
  launch(command: string, args?: string[]): Promise<void>;
  stop(): Promise<void>;
}

const KEY = /^[A-Za-z0-9_+]{1,40}$/;

/** Virtueller Bildschirm (Xvfb) + xdotool + ImageMagick: isoliert, ohne echten Monitor, kostenlos auf Linux-Runnern. */
export class XvfbBackend implements DesktopBackend {
  readonly kind = 'xvfb';
  private child: import('node:child_process').ChildProcess | null = null;
  constructor(private exec: Exec, private options: { display?: string; width?: number; height?: number; tmpDir?: string } = {}) {}
  private get display() { return this.options.display ?? ':99'; }
  private env() { return { DISPLAY: this.display }; }
  private bounds(x: number, y: number) {
    const width = this.options.width ?? 1280; const height = this.options.height ?? 800;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= height) throw new Error(`Koordinaten außerhalb des Bildschirms (${width}×${height}).`);
    return [String(Math.round(x)), String(Math.round(y))];
  }
  async start() {
    if (this.child) return;
    const { spawn } = await import('node:child_process');
    this.child = spawn('Xvfb', [this.display, '-screen', '0', `${this.options.width ?? 1280}x${this.options.height ?? 800}x24`, '-nolisten', 'tcp'], { stdio: 'ignore' });
    // Warten, bis der Bildschirm antwortet (max. 5 s).
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if ((await this.exec('xdotool', ['getdisplaygeometry'], { env: this.env(), timeoutMs: 2000 }).catch(() => ({ exitCode: 1 }))).exitCode === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('Virtueller Bildschirm startet nicht.');
  }
  async screenshot() {
    const file = path.join(this.options.tmpDir ?? os.tmpdir(), `agentix-screen-${Date.now()}.png`);
    const result = await this.exec('import', ['-window', 'root', file], { env: this.env(), timeoutMs: 15_000 });
    if (result.exitCode !== 0) throw new Error(`Bildschirmfoto fehlgeschlagen: ${result.stderr.slice(0, 200)}`);
    const data = await fs.readFile(file); await fs.rm(file, { force: true });
    return data;
  }
  async move(x: number, y: number) { await this.run(['mousemove', ...this.bounds(x, y)]); }
  async click(x: number, y: number, button: 'left' | 'right' | 'middle' = 'left', double = false) {
    await this.run(['mousemove', ...this.bounds(x, y), 'click', ...(double ? ['--repeat', '2'] : []), button === 'left' ? '1' : button === 'middle' ? '2' : '3']);
  }
  async type(text: string) { if (text.length > 2000) throw new Error('Text zu lang.'); await this.run(['type', '--delay', '20', '--', text]); }
  async key(combo: string) { if (!KEY.test(combo)) throw new Error('Ungültige Taste.'); await this.run(['key', '--', combo]); }
  async scroll(direction: 'up' | 'down', amount = 3) { await this.run(['click', '--repeat', String(Math.min(20, Math.max(1, amount))), direction === 'up' ? '4' : '5']); }
  async launch(command: string, args: string[] = []) {
    if (!/^[\w./+-]+$/.test(command)) throw new Error('Ungültiges Programm.');
    const { spawn } = await import('node:child_process');
    spawn(command, args, { stdio: 'ignore', detached: true, env: { ...process.env, ...this.env() } }).unref();
  }
  async stop() { this.child?.kill('SIGTERM'); this.child = null; }
  private async run(args: string[]) {
    const result = await this.exec('xdotool', args, { env: this.env(), timeoutMs: 15_000 });
    if (result.exitCode !== 0) throw new Error(`xdotool ${args[0]} fehlgeschlagen: ${result.stderr.slice(0, 200)}`);
  }
}

export { DESKTOP_ENVIRONMENTS } from '../src/core/desktop';
