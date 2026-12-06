import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    globals: false,
    // Creates the PostgreSQL test database and schema once
    globalSetup: ['tests/globalSetup.ts'],
    // All test files share one database, so run them one after another
    fileParallelism: false,
  },
});
