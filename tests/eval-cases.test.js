'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateRules } = require('../eval/run-eval');

it('rules match every hand-worked eval label', () => {
    const wrong = evaluateRules()
        .filter((r) => !r.rules_ok)
        .map((r) => r.id);
    assert.deepEqual(wrong, []);
});

describe('Eval gate', () => {
    const { gate } = require('../eval/run-eval');
    const summary = (holdout, rules = 36) => ({
        cases: 36,
        rules_correct: rules,
        by_set: { dev: { accepted_rate: 0.79 }, holdout: { accepted_rate: holdout } },
    });
    const baseline = summary(0.75);

    it('one holdout case of model variation passes', () => {
        assert.deepEqual(gate(summary(0.667), baseline), []);
    });
    it('two holdout cases fail', () => {
        assert.match(gate(summary(0.583), baseline)[0], /holdout acceptance fell/);
    });
    it('any rule label failing fails, whatever the narration did', () => {
        assert.match(gate(summary(0.75, 35), baseline)[0], /rules matched 35\/36/);
    });
});
