import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  test: {
    include: [`src/${mode === 'browser' || mode === 'gameplay' ? mode : 'api'}/**/*.test.ts`],
    globalSetup: './src/helpers/setup.ts',
    fileParallelism: false,
    testTimeout: 45_000,
    hookTimeout: 60_000,
    allowOnly: false,
  },
}));
