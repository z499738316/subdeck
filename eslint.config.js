import js from '@eslint/js';
import globals from 'globals';

const NODE_FILES = [
  'server.js',
  'src/**/*.js',
  'scripts/**/*.js',
  'test/**/*.js',
  '.claude/hooks/**/*.mjs',
  'tools/**/*.mjs',
];

export default [
  {
    ignores: [
      'node_modules/**',
      'substore/**',
      'substore-data/**',
      'data/**',
      '.claude/pipeline/**',
      'eval/fixtures/**',
      '**/*.min.js',
    ],
  },
  js.configs.recommended,
  {
    files: NODE_FILES,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
  },
  {
    files: ['public/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.browser,
    },
  },
];
