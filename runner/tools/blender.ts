import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { truncate } from '../../src/core/util';
import { relativeTo, resolveInside, runProcess, which } from '../sandbox';
import { num, ok, str, type ToolContext, type ToolImplementation } from './context';
import { snapshotFiles, reportProducedFiles } from './code';

const SERIES = process.env.AGENTIX_BLENDER_SERIES ?? '4.2'; // LTS-Serie

export async function findBlender(cacheDir: string): Promise<string | null> {
  if (process.env.BLENDER_PATH) return process.env.BLENDER_PATH;
  const system = await which('blender');
  if (system) return system;
  const dir = path.join(cacheDir, 'blender');
  const entries = await fs.readdir(dir).catch(() => [] as string[]);
  for (const entry of entries.sort().reverse()) {
    const candidate = path.join(dir, entry, 'blender');
    try { await fs.access(candidate); return candidate; } catch { /* weiter */ }
  }
  return null;
}

/** Lädt das offizielle Linux-Release von download.blender.org (einmalig, wird im Actions-Cache gehalten). */
export async function installBlender(ctx: ToolContext): Promise<string> {
  const base = `https://download.blender.org/release/Blender${SERIES}/`;
  ctx.events.emit({ kind: 'status', agentId: ctx.agentId, taskId: ctx.taskId, title: `Ich lade Blender ${SERIES} LTS (offizielles Linux-Release) in den Werkzeug-Cache.` });
  const listing = await (await fetch(base)).text();
  const versions = [...listing.matchAll(/blender-(\d+\.\d+\.\d+)-linux-x64\.tar\.xz/g)].map((match) => match[1]);
  if (!versions.length) throw new Error(`Keine Linux-Version unter ${base} gefunden.`);
  const version = versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1)!;
  const name = `blender-${version}-linux-x64.tar.xz`;
  const dir = path.join(ctx.cacheDir, 'blender');
  await fs.mkdir(dir, { recursive: true });
  const archive = path.join(dir, name);
  const response = await fetch(`${base}${name}`);
  if (!response.ok || !response.body) throw new Error(`Blender-Download fehlgeschlagen: HTTP ${response.status}`);
  const hash = createHash('sha256');
  const handle = await fs.open(archive, 'w');
  const reader = response.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; hash.update(value); await handle.write(value); }
  await handle.close();
  const digest = hash.digest('hex');
  const sums = await fetch(`${base}blender-${version}.sha256`).then((res) => (res.ok ? res.text() : ''), () => '');
  const expected = sums.split('\n').find((line) => line.includes(name))?.split(/\s+/)[0];
  if (expected && expected !== digest) { await fs.rm(archive, { force: true }); throw new Error('Blender-Prüfsumme stimmt nicht – Download verworfen.'); }
  const extract = await runProcess('tar', ['-xJf', archive, '-C', dir], { cwd: dir, timeoutMs: 600_000 });
  await fs.rm(archive, { force: true });
  if (extract.exitCode !== 0) throw new Error(`Entpacken fehlgeschlagen: ${extract.stderr.slice(0, 400)}`);
  await fs.writeFile(path.join(ctx.cacheDir, '.changed'), new Date().toISOString());
  const binary = path.join(dir, `blender-${version}-linux-x64`, 'blender');
  ctx.events.emit({ kind: 'status', agentId: ctx.agentId, taskId: ctx.taskId, title: `Blender ${version} ist bereit${expected ? ' (Prüfsumme verifiziert)' : ''}.` });
  return binary;
}

async function blenderBinary(ctx: ToolContext) { return (await findBlender(ctx.cacheDir)) ?? installBlender(ctx); }

async function runBlender(ctx: ToolContext, args: string[], timeoutMs: number) {
  const binary = await blenderBinary(ctx);
  return ctx.runAs(binary, ['-b', '--factory-startup', '-noaudio', ...args], { cwd: ctx.workspace, timeoutMs, env: { BLENDER_USER_CONFIG: path.join(ctx.cacheDir, 'blender-config') } });
}

export const blenderTools: ToolImplementation[] = [
  {
    name: 'blender_run', permission: 'execute', available: (caps) => (caps.os === 'linux' || caps.blender ? null : 'Blender-Automatik nur unter Linux oder mit BLENDER_PATH'),
    async run(args, ctx) {
      const script = str(args, 'script');
      const blendFile = str(args, 'blendFile', { optional: true });
      const saveAs = str(args, 'saveAs', { optional: true });
      const scriptDir = path.join(ctx.cacheDir, 'scripts'); await fs.mkdir(scriptDir, { recursive: true });
      const scriptPath = path.join(scriptDir, `blender-${createHash('sha1').update(ctx.callId).digest('hex').slice(0, 10)}.py`);
      let wrapped = `import bpy\n${script}\n`;
      let saveTarget: string | null = null;
      if (saveAs) {
        saveTarget = await resolveInside(ctx.workspace, saveAs);
        ctx.assertWritable(relativeTo(ctx.workspace, saveTarget));
        await fs.mkdir(path.dirname(saveTarget), { recursive: true });
        wrapped += `\nbpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(saveTarget)})\n`;
      }
      await fs.writeFile(scriptPath, wrapped); await fs.chmod(scriptPath, 0o644);
      const fileArgs = blendFile ? [await resolveInside(ctx.workspace, blendFile, { mustExist: true })] : [];
      const before = await snapshotFiles(ctx.workspace);
      ctx.events.emit({ kind: 'status', agentId: ctx.agentId, taskId: ctx.taskId, title: blendFile ? `Ich bearbeite gerade die Blender-Szene ${blendFile}.` : 'Ich erstelle gerade eine Blender-Szene per Skript.' });
      const result = await runBlender(ctx, [...fileArgs, '--python-exit-code', '1', '--python', scriptPath], num(args, 'timeoutSec', 900, 10, 3600) * 1000);
      const produced = await reportProducedFiles(ctx, before, 'Blender');
      const pythonErrors = (result.stdout + result.stderr).split('\n').filter((line) => /Error|Traceback/.test(line)).slice(0, 20);
      return { content: `Exit-Code ${result.exitCode} · ${Math.round(result.durationMs / 1000)} s\n${pythonErrors.length ? `Fehler:\n${pythonErrors.join('\n')}\n` : ''}${truncate(result.stdout, 12_000)}${produced.length ? `\nDateien: ${produced.join(', ')}` : ''}`, isError: result.exitCode !== 0, data: { exitCode: result.exitCode, produced } };
    },
  },
  {
    name: 'blender_render', permission: 'execute', available: (caps) => (caps.os === 'linux' || caps.blender ? null : 'Blender-Automatik nur unter Linux oder mit BLENDER_PATH'),
    async run(args, ctx) {
      const blendFile = await resolveInside(ctx.workspace, str(args, 'blendFile'), { mustExist: true });
      const output = await resolveInside(ctx.workspace, str(args, 'output'));
      ctx.assertWritable(relativeTo(ctx.workspace, output));
      await fs.mkdir(path.dirname(output), { recursive: true });
      const resolution = Array.isArray(args.resolution) ? (args.resolution as number[]).map(Number) : [960, 540];
      const samples = num(args, 'samples', 32, 1, 4096);
      const frame = num(args, 'frame', 1, 0, 1_000_000);
      const setup = `import bpy\nscene = bpy.context.scene\nscene.render.engine = 'CYCLES'\nscene.cycles.device = 'CPU'\nscene.cycles.samples = ${samples}\nscene.render.resolution_x = ${Math.max(16, Math.min(7680, resolution[0] || 960))}\nscene.render.resolution_y = ${Math.max(16, Math.min(4320, resolution[1] || 540))}\nscene.render.resolution_percentage = 100\nscene.render.image_settings.file_format = 'PNG'\nscene.frame_set(${frame})\nscene.render.filepath = ${JSON.stringify(output)}\nbpy.ops.render.render(write_still=True)\n`;
      const scriptDir = path.join(ctx.cacheDir, 'scripts'); await fs.mkdir(scriptDir, { recursive: true });
      const scriptPath = path.join(scriptDir, `render-${createHash('sha1').update(ctx.callId).digest('hex').slice(0, 10)}.py`);
      await fs.writeFile(scriptPath, setup); await fs.chmod(scriptPath, 0o644);
      ctx.events.emit({ kind: 'status', agentId: ctx.agentId, taskId: ctx.taskId, title: `Ich rendere ${path.basename(blendFile)} mit Cycles auf der CPU (${samples} Samples).` });
      const result = await runBlender(ctx, [blendFile, '--python-exit-code', '1', '--python', scriptPath], num(args, 'timeoutSec', 1800, 30, 5400) * 1000);
      const rendered = await fs.stat(output).catch(() => null);
      if (result.exitCode !== 0 || !rendered) return { content: `Rendering fehlgeschlagen (Exit ${result.exitCode}).\n${truncate(result.stdout + result.stderr, 8000)}`, isError: true };
      const artifact = await ctx.publishArtifact({ absolutePath: output, title: `Rendering: ${path.basename(blendFile)}`, description: `Cycles CPU · ${samples} Samples · ${resolution.join('×')}`, kind: 'image' });
      ctx.fileEvent('create', relativeTo(ctx.workspace, output), { bytes: rendered.size, artifactId: artifact.id, title: 'Rendering erstellt' });
      const time = (result.stdout.match(/Time:\s*([\d:.]+)/g) ?? []).at(-1);
      return ok(`Rendering gespeichert: ${relativeTo(ctx.workspace, output)} (${rendered.size} Bytes${time ? `, ${time}` : ''}). In der Ergebnisgalerie sichtbar.`, { artifactId: artifact.id });
    },
  },
];
