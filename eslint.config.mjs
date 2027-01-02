// Root ESLint flat config shared by every workspace package.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/out/**',
      '**/coverage/**',
      '**/.turbo/**',
      'apps/mobile/**',
      '**/src/gen/**',
      '**/next-env.d.ts',
      '**/playwright-report/**',
      '**/test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      // Logging must go through the observability package, which redacts secrets and PII.
      'no-console': 'error',
      eqeqeq: ['error', 'always'],
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.name='parseFloat']",
          message: 'Use decimal arithmetic for money and payroll values, never floating point.',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      // NestJS modules are decorated classes with no instance members.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    },
  },
  {
    // Browser code: the web apps and the packages they share.
    files: [
      'apps/web/src/**',
      'apps/control-plane/src/**',
      'packages/ui/src/**',
      'packages/web-kit/src/**',
    ],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Build and local-server scripts print progress to the terminal.
    files: ['packages/web-kit/scripts/**', 'scripts/**'],
    rules: { 'no-console': 'off' },
  },
  prettier,
);
