import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const alias = {
  '@shared': fileURLToPath(new URL('./supabase/functions/_shared', import.meta.url)),
  '@': fileURLToPath(new URL('./src', import.meta.url)),
};

// Unit tests run under Node: expo-speech needs Expo's native runtime, so they get a stand-in.
const unitAlias = {
  ...alias,
  'expo-speech': fileURLToPath(new URL('./tests/stubs/expo-speech.ts', import.meta.url)),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: unitAlias },
        test: {
          name: 'unit',
          environment: 'node',
          include: [
            'supabase/functions/_shared/**/__tests__/**/*.test.ts',
            'supabase/seed/**/__tests__/**/*.test.ts',
            'src/**/__tests__/**/*.test.ts',
          ],
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          // Shared hosted project: run integration files one at a time.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
