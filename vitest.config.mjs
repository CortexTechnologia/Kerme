import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.{js,mjs,cjs}'],
    exclude: ['node_modules', '.agents', 'frontend', 'dist'],
  },
});
