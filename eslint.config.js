// https://docs.expo.dev/guides/using-eslint/
const { defineConfig, globalIgnores } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  globalIgnores([
    'dist/*',
    '.expo/*',
    'node_modules/*',
    // Deno entry points use Deno globals and npm: specifiers; checked by Deno, not ESLint.
    'supabase/functions/*/index.ts',
  ]),
  expoConfig,
]);
