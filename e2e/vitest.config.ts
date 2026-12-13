import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/api/security/*.test.ts', 'src/api/user-flows/*.test.ts'],
    globalSetup: './src/helpers/setup.ts',
    fileParallelism: false,
    testTimeout: 45_000,
    hookTimeout: 60_000,
    allowOnly: false,
  },
});
