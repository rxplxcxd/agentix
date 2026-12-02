import fs from 'node:fs/promises';
import { truncate } from '../../src/core/util';
import { relativeTo, resolveInside } from '../sandbox';
import { reportProducedFiles, snapshotFiles } from './code';
import { num, ok, str, strList, type ToolContext, type ToolImplementation } from './context';
import { ensureDependency } from '../deps';

/** ffmpeg aus dem System oder – falls fehlend – geprüft installiert (Abhängigkeitsmanager). */
async function ffmpegBinary(ctx: ToolContext) {
  const status = await ensureDependency('ffmpeg', ctx.cacheDir, (line) => ctx.events.emit({ kind: 'tool', agentId: ctx.agentId, taskId: ctx.taskId, tool: 'ffmpeg', status: 'info', title: line }));
  if (status.missing || !status.path) throw new Error(`ffmpeg nicht verfügbar: ${status.missing ?? 'unbekannt'}`);
  return status.path;
}

export const mediaTools: ToolImplementation[] = [
  {
    name: 'image_process', permission: 'execute', available: (caps) => (caps.ffmpeg || caps.os === 'linux' ? null : 'ffmpeg nicht installiert (automatische Installation nur unter Linux)'),
    async run(args, ctx) {
      const input = await resolveInside(ctx.workspace, str(args, 'input'), { mustExist: true });
      const output = await resolveInside(ctx.workspace, str(args, 'output'));
      ctx.assertWritable(relativeTo(ctx.workspace, output));
      const width = num(args, 'width', 1024, 16, 8192);
      const result = await ctx.runAs(await ffmpegBinary(ctx), ['-y', '-loglevel', 'error', '-i', input, '-vf', `scale=${Math.round(width)}:-2`, output], { cwd: ctx.workspace, timeoutMs: 300_000 });
      if (result.exitCode !== 0) return { content: `ffmpeg-Fehler: ${truncate(result.stderr, 3000)}`, isError: true };
      const artifact = await ctx.publishArtifact({ absolutePath: output, title: relativeTo(ctx.workspace, output), kind: 'image' });
      ctx.fileEvent('create', relativeTo(ctx.workspace, output), { bytes: (await fs.stat(output)).size, artifactId: artifact.id });
      return ok(`Bild gespeichert: ${relativeTo(ctx.workspace, output)}`);
    },
  },
  {
    name: 'ffmpeg', permission: 'execute', available: (caps) => (caps.ffmpeg || caps.os === 'linux' ? null : 'ffmpeg nicht installiert (automatische Installation nur unter Linux)'),
    async run(args, ctx) {
      const argv = strList(args, 'args');
      if (!argv.length || argv.length > 80) throw new Error('1–80 Argumente angeben.');
      if (argv.some((arg) => arg.startsWith('/') && !arg.startsWith(ctx.workspace))) throw new Error('Absolute Pfade außerhalb des Arbeitsbereichs sind nicht erlaubt.');
      const before = await snapshotFiles(ctx.workspace);
      const result = await ctx.runAs(await ffmpegBinary(ctx), ['-hide_banner', '-nostdin', ...argv], { cwd: ctx.workspace, timeoutMs: 1_800_000 });
      const produced = await reportProducedFiles(ctx, before, 'FFmpeg');
      return { content: `Exit-Code ${result.exitCode}\n${truncate(result.stderr, 6000)}${produced.length ? `\nDateien: ${produced.join(', ')}` : ''}`, isError: result.exitCode !== 0 };
    },
  },
];

export const artifactTools: ToolImplementation[] = [
  {
    name: 'publish_artifact', permission: 'write', available: () => null,
    async run(args, ctx) {
      const absolute = await resolveInside(ctx.workspace, str(args, 'path'), { mustExist: true });
      const artifact = await ctx.publishArtifact({ absolutePath: absolute, title: str(args, 'title', { optional: true, max: 200 }) || undefined, description: str(args, 'description', { optional: true, max: 2000 }) || undefined });
      return ok(`Ergebnis veröffentlicht: ${artifact.name} (${artifact.kind}, ${artifact.storage.type === 'github' ? 'im Repository-Branch agentix-artifacts' : 'direkt in der App'})`, { artifactId: artifact.id });
    },
  },
];
