import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/online/**/*.test.ts'], environment: 'node', testTimeout: 1_500_000, hookTimeout: 300_000, pool: 'forks', fileParallelism: false },
});
