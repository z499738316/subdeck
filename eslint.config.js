import js from '@eslint/js';
import globals from 'globals';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

/*
 * S6-7：jsx-a11y 推荐集按插件原值落地——推荐集本身为 off 的 3 条规则
 * （label-has-for / anchor-ambiguous-text / control-has-associated-label）保持 off，
 * 其余规则为 error；推荐集自带的 options 原样保留。不取子集、不按文件豁免。
 */
const JSX_A11Y_RULES = Object.fromEntries(
  Object.entries(jsxA11y.flatConfigs.recommended.rules).map(([name, value]) => {
    const [severity, ...options] = Array.isArray(value) ? value : [value];
    return [name, [severity === 'off' ? 'off' : 'error', ...options]];
  }),
);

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
    // S6-7：前端 TSX（含 *.test.tsx）启用 jsx-a11y 推荐集；3 条推荐集原值 off，其余 error。
    // 范围只到 web/src 的 TSX；web/*.ts 与 e2e/** 不纳入。
    files: ['web/src/**/*.tsx'],
    plugins: { 'jsx-a11y': jsxA11y },
    rules: JSX_A11Y_RULES,
  },
  {
    files: ['web/src/**/*.test.{ts,tsx}', 'web/src/test/**/*.{ts,tsx}', 'e2e/**/*.ts'],
    rules: {
      'react-refresh/only-export-components': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
];
