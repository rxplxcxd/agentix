// Bündelt den Cloud-Runner in eine einzelne ESM-Datei, die der Setup-Assistent ins Projekt-Repository schreibt.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';

const outfile = 'public/runner/agentix-runner.mjs';
await build({
  entryPoints: ['runner/index.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile,
  external: ['playwright'], legalComments: 'none', minify: true, keepNames: true,
  banner: { js: "import { createRequire as __agentixCreateRequire } from 'node:module'; const require = __agentixCreateRequire(import.meta.url);" },
});
const data = await fs.readFile(outfile);
const manifest = { version: JSON.parse(await fs.readFile('package.json', 'utf8')).version, runnerVersion: (await fs.readFile('runner/index.ts', 'utf8')).match(/RUNNER_VERSION = '([^']+)'/)[1], sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length, builtAt: new Date().toISOString() };
await fs.writeFile('public/runner/manifest.json', JSON.stringify(manifest, null, 2));
console.log(`Runner gebaut: ${outfile} (${(data.length / 1024).toFixed(0)} KB, sha256 ${manifest.sha256.slice(0, 12)}…)`);
