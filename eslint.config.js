import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

const NODE_FILES = [
  'server.js',
  'src/**/*.js',
  'scripts/**/*.js',
  'scripts/**/*.mjs',
  'test/**/*.js',
  'test/**/*.mjs',
  '.claude/hooks/**/*.mjs',
  'tools/**/*.mjs',
];

export default [
  {
    ignores: [
      'node_modules/**',
      '.deploy-tmp/**',
      'substore/**',
      'substore-data/**',
      'data/**',
      '.claude/pipeline/**',
      'eval/fixtures/**',
      'public/**',
      'web/dist/**',
      '**/*.min.js',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: NODE_FILES,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
  },
  {
    // 运行期日志统一走 src/infra/logger.js（coding-standards 第 10 章）；scripts/tools/test 不受影响。
    // 一行一条语句（coding-standards 第 5 章）：禁止为规模门禁压行，不得用 disable 绕过。
    files: ['src/**/*.js'],
    rules: {
      'no-console': 'error',
      'max-statements-per-line': ['error', { max: 1 }],
    },
  },
  {
    // 允许清单只放启动/退出横幅所在的 infra 三文件，禁止通配扩大；S3-6c 起禁止用 disable 注释关闭
    // no-console / max-statements-per-line（npm run lint 的禁用注释拦截，见 coding-standards 2.2）。
    files: ['src/infra/lifecycle.js', 'src/infra/shutdown.js', 'src/infra/proxy-socket.js'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['web/public/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: globals.browser,
    },
  },
  {
    files: ['web/src/**/*.{ts,tsx}', 'web/*.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.es2024 },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['web/src/**/*.test.{ts,tsx}', 'web/src/test/**/*.{ts,tsx}', 'e2e/**/*.ts'],
    rules: {
      'react-refresh/only-export-components': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
];
