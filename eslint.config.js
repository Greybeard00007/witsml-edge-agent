'use strict';

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
    { ignores: ['node_modules/', 'data/', 'logs/', 'eval/results/'] },
    js.configs.recommended,
    {
        files: ['**/*.js'],
        languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: { ...globals.node } },
        rules: {
            'no-unused-vars': ['error', { argsIgnorePattern: '^_|^next$|^req$', caughtErrors: 'none' }],
            eqeqeq: ['error', 'smart'],
            'prefer-const': 'error',
            'no-var': 'error',
        },
    },
    {
        files: ['public/**/*.js'],
        languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
    },
];
