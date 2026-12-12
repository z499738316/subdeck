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
  'server.ts',
  'src/**/*.js',
  'src/**/*.ts',
  'scripts/**/*.js',
  'scripts/**/*.mjs',
  'scripts/**/*.ts',
  'test/**/*.js',
  'test/**/*.mjs',
  'test/**/*.ts',
  '.claude/hooks/**/*.mjs',
  '.claude/hooks/**/*.ts',
  'tools/**/*.mjs',
  'tools/**/*.ts',
];

// 全量 TS 迁移期（批次 0 起）：.ts 文件禁止 JSDoc 类型标签（类型直接写在 TS 中）。
// 不引入 eslint-plugin-jsdoc 依赖，用本地规则实现同等拦截。
const TYPESCRIPT_MIGRATION_PLUGIN = {
  rules: {
    'no-jsdoc-types': {
      meta: {
        type: 'problem',
        docs: {
          description: 'TS 文件禁止 JSDoc 类型标签（@type/@param/@returns/@typedef/@property）',
        },
        schema: [],
        messages: {
          unexpected: 'TS 文件禁止 JSDoc 类型标签 {{tag}}；类型直接写在 TypeScript 中',
        },
      },
      create(context) {
        const sourceCode = context.sourceCode ?? context.getSourceCode();
        return {
          Program() {
            for (const comment of sourceCode.getAllComments()) {
              if (comment.type !== 'Block') continue;
              const match = /@(type|param|returns|typedef|property)\b/.exec(comment.value);
              if (!match) continue;
              context.report({
                loc: comment.loc,
                messageId: 'unexpected',
                data: { tag: `@${match[1]}` },
              });
            }
          },
        };
      },
    },
  },
};

const TYPESCRIPT_MIGRATION_RULES = {
  '@typescript-eslint/no-explicit-any': 'error',
  '@typescript-eslint/ban-ts-comment': 'error',
  'ts-migration/no-jsdoc-types': 'error',
};

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      '**/*.tsbuildinfo',
      '.deploy-tmp/**',
      'substore/**',
      'substore-data/**',
      'data/**',
      '.claude/pipeline/**',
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
    // 全量 TS 迁移期规则只作用于后端/测试/脚本 .ts；不改变现有 .js 与 web/src 的检查口径。
    files: ['server.ts', 'src/**/*.ts', 'scripts/**/*.ts', 'test/**/*.ts', 'tools/**/*.ts'],
    plugins: { 'ts-migration': TYPESCRIPT_MIGRATION_PLUGIN },
    rules: TYPESCRIPT_MIGRATION_RULES,
  },
  {
    // S6-补漏-1-4：结构提示规则（warn 不阻断）只作用于后端 src 与前端源码（含 web/src 测试）；
    // 不含 web/*.ts、e2e/**、scripts/**、test/**、tools/**；不对存量做文件级豁免或 disable。
    // 阈值按 01 D4 程序上调：15/4 实测新增 380（233+147）>30，取使合计 ≤30 的最小阈值组合
    // complexity 30 + max-params 6；2026-12-06 清理后实测 0+0=0，保留 warn 防回潮。
    files: ['src/**/*.js', 'src/**/*.ts', 'web/src/**/*.{ts,tsx}'],
    rules: {
      complexity: ['warn', 30],
      'max-params': ['warn', 6],
    },
  },
  {
    // 运行期日志统一走 src/infra/logger.ts（coding-standards 第 10 章）；scripts/tools/test 不受影响。
    // 一行一条语句（coding-standards 第 5 章）：禁止为规模门禁压行，不得用 disable 绕过。
    files: ['src/**/*.js', 'src/**/*.ts'],
    rules: {
      'no-console': 'error',
      'max-statements-per-line': ['error', { max: 1 }],
    },
  },
  {
    // 允许清单只放启动/退出横幅模块 banners.ts，禁止通配扩大；S3-6c 起禁止用 disable 注释关闭
    // no-console / max-statements-per-line（npm run lint 的禁用注释拦截，见 coding-standards 2.2）。
    files: ['src/infra/banners.ts'],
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
