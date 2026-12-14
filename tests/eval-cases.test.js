'use strict';

const { it } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateRules } = require('../eval/run-eval');

it('rules match every hand-worked eval label', () => {
    const wrong = evaluateRules()
        .filter((r) => !r.rules_ok)
        .map((r) => r.id);
    assert.deepEqual(wrong, []);
});
