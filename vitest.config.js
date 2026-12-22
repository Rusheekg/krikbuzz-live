import { defineConfig } from 'vitest/config';

// Backend suite only; the client has its own config and jsdom environment.
export default defineConfig({ test: { include: ['tests/**/*.test.js'] } });
