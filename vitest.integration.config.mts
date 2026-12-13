import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.integration.test.ts'],
    globalSetup: ['./src/test/integrationRoot.ts'],
    setupFiles: ['./src/test/setup.ts'],
    maxWorkers: 1,
    fileParallelism: false,
  },
});
