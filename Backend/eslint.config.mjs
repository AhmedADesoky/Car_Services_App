import tsParser from '@typescript-eslint/parser';

const correctnessRules = {
  'no-async-promise-executor': 'error',
  'no-debugger': 'error',
  'no-dupe-args': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-empty-pattern': 'error',
  'no-eval': 'error',
  'no-fallthrough': 'error',
  'no-implied-eval': 'error',
  'no-invalid-regexp': 'error',
  'no-loss-of-precision': 'error',
  'no-prototype-builtins': 'error',
  'no-self-compare': 'error',
  'no-sparse-arrays': 'error',
  'no-throw-literal': 'error',
  'no-unreachable': 'error',
  'no-unsafe-finally': 'error',
  'no-unsafe-negation': 'error',
  'use-isnan': 'error',
};

export default [
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  {
    files: ['{src,Database,Tests,Tooling}/**/*.ts'],
    languageOptions: { parser: tsParser },
    rules: correctnessRules,
  },
  {
    files: ['eslint.config.mjs', 'Tooling/**/*.{js,mjs}'],
    rules: correctnessRules,
  },
  {
    // An unverified session lock release must fail an otherwise completed migration.
    files: ['Database/Scripts/Run_Migrations.ts'],
    rules: { 'no-unsafe-finally': 'off' },
  },
];
