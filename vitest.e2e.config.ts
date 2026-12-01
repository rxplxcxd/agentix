import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/e2e/**/*.e2e.ts'], environment: 'node', testTimeout: 240_000, hookTimeout: 300_000, pool: 'forks', fileParallelism: false, sequence: { concurrent: false } },
});
