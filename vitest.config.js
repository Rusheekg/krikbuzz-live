import { defineConfig } from 'vitest/config';

// Backend suite only; the client has its own config and jsdom environment.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.js'],
    // Never inherit live provider credentials from the server's environment.
    env: { LLM_PROVIDER: 'none', LLM_API_KEY: '', REDIS_URL: '' },
  },
});
