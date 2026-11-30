import fs from 'node:fs/promises';
import path from 'node:path';
import { truncate } from '../../src/core/util';
import { relativeTo, resolveInside } from '../sandbox';
import { makeDiff, walk } from './files';
import { ok, str, type ToolContext, type ToolImplementation } from './context';

async function findUproject(ctx: ToolContext, hint: string) {
  const start = await resolveInside(ctx.workspace, hint || '.', { mustExist: true });
  if (start.endsWith('.uproject')) return start;
  const files: Array<{ path: string; type: 'file' | 'dir'; bytes: number }> = [];
  await walk(ctx.workspace, start, 3, 5000, files);
  const found = files.find((file) => file.type === 'file' && file.path.endsWith('.uproject'));
  if (!found) throw new Error('Keine .uproject-Datei gefunden.');
  return path.join(ctx.workspace, found.path);
}

/** Setzt einen Schlüssel in einer Unreal-INI-Datei (Abschnitt wird bei Bedarf angelegt). */
export function setIniValue(text: string, section: string, key: string, value: string) {
  const header = section.startsWith('[') ? section : `[${section}]`;
  const lines = text.split(/\r?\n/);
  let start = lines.findIndex((line) => line.trim() === header);
  if (start === -1) { if (lines.at(-1) !== '') lines.push(''); lines.push(header, `${key}=${value}`); return lines.join('\n'); }
  let end = lines.findIndex((line, index) => index > start && /^\[.*\]$/.test(line.trim()));
  if (end === -1) end = lines.length;
  const existing = lines.slice(start + 1, end).findIndex((line) => line.split('=')[0]?.trim() === key);
  if (existing >= 0) lines[start + 1 + existing] = `${key}=${value}`;
  else { let insert = end; while (insert > start + 1 && lines[insert - 1].trim() === '') insert -= 1; lines.splice(insert, 0, `${key}=${value}`); }
  return lines.join('\n');
}

const BASES: Record<string, { prefix: string; include: string; extra: string }> = {
  AActor: { prefix: 'A', include: 'GameFramework/Actor.h', extra: 'virtual void BeginPlay() override;\n\tvirtual void Tick(float DeltaTime) override;' },
  UActorComponent: { prefix: 'U', include: 'Components/ActorComponent.h', extra: 'virtual void BeginPlay() override;' },
  AGameModeBase: { prefix: 'A', include: 'GameFramework/GameModeBase.h', extra: '' },
  UObject: { prefix: 'U', include: 'UObject/Object.h', extra: '' },
};

export function scaffoldClass(module: string, className: string, baseClass: string) {
  const base = BASES[baseClass];
  if (!base) throw new Error(`Basisklasse ${baseClass} wird nicht unterstützt (${Object.keys(BASES).join(', ')}).`);
  if (!/^[A-Z][A-Za-z0-9_]{1,60}$/.test(className) || !/^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(module)) throw new Error('Ungültiger Klassen- oder Modulname.');
  const full = `${base.prefix}${className}`;
  const api = `${module.toUpperCase()}_API`;
  const header = `#pragma once\n\n#include "CoreMinimal.h"\n#include "${base.include}"\n#include "${className}.generated.h"\n\nUCLASS()\nclass ${api} ${full} : public ${baseClass}\n{\n\tGENERATED_BODY()\n\npublic:\n\t${full}();\n${base.extra ? `\nprotected:\n\t${base.extra}\n` : ''}};\n`;
  const ctor = baseClass === 'AActor' ? '\tPrimaryActorTick.bCanEverTick = true;\n' : baseClass === 'UActorComponent' ? '\tPrimaryComponentTick.bCanEverTick = false;\n' : '';
  const methods = baseClass === 'AActor' ? `\nvoid ${full}::BeginPlay()\n{\n\tSuper::BeginPlay();\n}\n\nvoid ${full}::Tick(float DeltaTime)\n{\n\tSuper::Tick(DeltaTime);\n}\n` : baseClass === 'UActorComponent' ? `\nvoid ${full}::BeginPlay()\n{\n\tSuper::BeginPlay();\n}\n` : '';
  const source = `#include "${className}.h"\n\n${full}::${full}()\n{\n${ctor}}\n${methods}`;
  return { header, source, full };
}

export const unrealTools: ToolImplementation[] = [
  {
    name: 'unreal_project', permission: 'read', available: () => null,
    async run(args, ctx) {
      const file = await findUproject(ctx, str(args, 'path', { optional: true }));
      const root = path.dirname(file);
      const project = JSON.parse(await fs.readFile(file, 'utf8'));
      ctx.fileEvent('read', relativeTo(ctx.workspace, file), { title: `Unreal-Projekt untersucht: ${path.basename(file)}` });
      const files: Array<{ path: string; type: 'file' | 'dir'; bytes: number }> = [];
      await walk(root, root, 6, 8000, files);
      const buildFiles = files.filter((entry) => entry.path.endsWith('.Build.cs')).map((entry) => entry.path);
      const targets = files.filter((entry) => entry.path.endsWith('.Target.cs')).map((entry) => entry.path);
      const configs = files.filter((entry) => /^Config\/.*\.ini$/.test(entry.path)).map((entry) => entry.path);
      const sources = files.filter((entry) => /^Source\/.*\.(h|cpp)$/.test(entry.path)).length;
      const engineAvailable = Boolean(process.env.UE_ROOT);
      return ok([
        `Projekt: ${path.basename(file)} · Engine-Version: ${project.EngineAssociation ?? 'unbekannt'}`,
        `Module: ${(project.Modules ?? []).map((item: any) => `${item.Name} (${item.Type}, ${item.LoadingPhase})`).join(', ') || 'keine'}`,
        `Plugins: ${(project.Plugins ?? []).map((item: any) => `${item.Name}${item.Enabled ? '' : ' (aus)'}`).join(', ') || 'keine'}`,
        `Build-Dateien: ${buildFiles.join(', ') || 'keine'}`, `Targets: ${targets.join(', ') || 'keine'}`, `Konfiguration: ${configs.join(', ') || 'keine'}`, `C++-Dateien: ${sources}`,
        `Engine in dieser Umgebung: ${engineAvailable ? `ja (UE_ROOT=${process.env.UE_ROOT})` : 'nein – Builds/Tests nur auf einem self-hosted Runner mit installierter Unreal Engine möglich'}`,
      ].join('\n'), { modules: project.Modules?.length ?? 0, engineAvailable });
    },
  },
  {
    name: 'unreal_scaffold_class', permission: 'write', available: () => null,
    async run(args, ctx) {
      const module = str(args, 'module', { max: 80 }); const className = str(args, 'className', { max: 80 });
      const { header, source, full } = scaffoldClass(module, className, str(args, 'baseClass', { max: 40 }));
      const project = await findUproject(ctx, '.').catch(() => null);
      const root = project ? path.dirname(project) : ctx.workspace;
      const moduleDir = path.join(root, 'Source', module);
      const publicDir = await fs.stat(path.join(moduleDir, 'Public')).then(() => path.join(moduleDir, 'Public'), () => moduleDir);
      const privateDir = await fs.stat(path.join(moduleDir, 'Private')).then(() => path.join(moduleDir, 'Private'), () => moduleDir);
      const headerPath = path.join(publicDir, `${className}.h`); const sourcePath = path.join(privateDir, `${className}.cpp`);
      for (const [file, content] of [[headerPath, header], [sourcePath, source]] as const) {
        const rel = relativeTo(ctx.workspace, await resolveInside(ctx.workspace, relativeTo(ctx.workspace, file)));
        ctx.assertWritable(rel);
        if (await fs.stat(file).catch(() => null)) throw new Error(`${rel} existiert bereits.`);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, content);
        ctx.fileEvent('create', rel, { bytes: content.length, diff: makeDiff(rel, '', content) });
      }
      return ok(`${full} angelegt:\n${relativeTo(ctx.workspace, headerPath)}\n${relativeTo(ctx.workspace, sourcePath)}\nHinweis: Kompilieren erfordert eine Unreal-Engine-Installation (unreal_build).`);
    },
  },
  {
    name: 'unreal_config', permission: 'write', available: () => null,
    async run(args, ctx) {
      const file = await resolveInside(ctx.workspace, str(args, 'file'));
      if (!file.endsWith('.ini')) throw new Error('Nur .ini-Dateien.');
      const rel = relativeTo(ctx.workspace, file);
      ctx.assertWritable(rel);
      const before = await fs.readFile(file, 'utf8').catch(() => '');
      const after = setIniValue(before, str(args, 'section', { max: 200 }), str(args, 'key', { max: 200 }), str(args, 'value', { optional: true, max: 4000 }));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, after);
      ctx.fileEvent(before ? 'modify' : 'create', rel, { diff: makeDiff(rel, before, after) });
      return ok(`${rel} aktualisiert.`);
    },
  },
  {
    name: 'unreal_build', permission: 'execute', available: () => (process.env.UE_ROOT ? null : 'Keine Unreal-Engine-Installation (UE_ROOT). GitHub-hosted Runner haben weder Platz (Engine > 100 GB) noch GPU; self-hosted Runner verwenden.'),
    async run(args, ctx) {
      const ueRoot = process.env.UE_ROOT!;
      const project = await findUproject(ctx, '.');
      const action = str(args, 'action', { max: 20 });
      const platform = str(args, 'platform', { optional: true, max: 20 }) || (process.platform === 'win32' ? 'Win64' : 'Linux');
      const configuration = str(args, 'configuration', { optional: true, max: 20 }) || 'Development';
      const target = str(args, 'target', { optional: true, max: 100 }) || `${path.basename(project, '.uproject')}Editor`;
      if (![platform, configuration, target].every((value) => /^[A-Za-z0-9_]+$/.test(value))) throw new Error('Ungültige Build-Parameter.');
      const batch = path.join(ueRoot, 'Engine', 'Build', 'BatchFiles', process.platform === 'win32' ? '' : 'Linux');
      let command: string; let commandArgs: string[];
      if (action === 'build') { command = path.join(batch, process.platform === 'win32' ? 'Build.bat' : 'Build.sh'); commandArgs = [target, platform, configuration, `-Project=${project}`, '-WaitMutex']; }
      else if (action === 'cook') { command = path.join(ueRoot, 'Engine', 'Build', 'BatchFiles', process.platform === 'win32' ? 'RunUAT.bat' : 'RunUAT.sh'); commandArgs = ['BuildCookRun', `-project=${project}`, `-platform=${platform}`, `-clientconfig=${configuration}`, '-cook', '-stage', '-pak', '-unattended', '-nop4']; }
      else if (action === 'test') { command = path.join(ueRoot, 'Engine', 'Binaries', process.platform === 'win32' ? 'Win64' : 'Linux', process.platform === 'win32' ? 'UnrealEditor-Cmd.exe' : 'UnrealEditor-Cmd'); commandArgs = [project, '-ExecCmds=Automation RunTests Project;Quit', '-unattended', '-nullrhi', '-nosplash', '-log']; }
      else throw new Error('action muss build, cook oder test sein.');
      ctx.events.emit({ kind: 'status', agentId: ctx.agentId, taskId: ctx.taskId, title: `Ich starte den Unreal-${action === 'build' ? 'Build' : action === 'test' ? 'Automationstest' : 'Cook'} (${target} ${platform} ${configuration}).` });
      const result = await ctx.runAs(command, commandArgs, { cwd: path.dirname(project), timeoutMs: 3 * 3_600_000 });
      const log = `${result.stdout}\n${result.stderr}`;
      const errors = log.split('\n').filter((line) => /\berror\b|Error:|FAILED|Test Failed/i.test(line)).slice(0, 60);
      const logFile = path.join(await resolveInside(ctx.workspace, 'agentix-results/logs'), `unreal-${action}-${Date.now()}.log`);
      await fs.mkdir(path.dirname(logFile), { recursive: true }); await fs.writeFile(logFile, log);
      await ctx.publishArtifact({ absolutePath: logFile, title: `Unreal ${action} Log`, kind: 'log' });
      return { content: `Exit-Code ${result.exitCode} · ${Math.round(result.durationMs / 1000)} s\n${errors.length ? `Gefundene Fehler (${errors.length}):\n${errors.join('\n')}` : 'Keine Fehlerzeilen im Log.'}\n…\n${truncate(log.slice(-6000), 6000)}`, isError: result.exitCode !== 0 };
    },
  },
];
