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

describe('Hand labels on accepted narratives', () => {
    const { labelReport, loadLabels, gate } = require('../eval/run-eval');
    const labels = new Map([
        ['a\u0000good text', { label: 'correct' }],
        ['b\u0000thin text', { label: 'vague' }],
        ['c\u0000bad text', { label: 'wrong' }],
    ]);
    const run = (rows) => rows.map(([id, narrative, status = 'accepted']) => ({ id, narrative, status }));

    it('counts accepted narratives by label, matching on case and exact text', () => {
        const r = labelReport(
            run([
                ['a', 'good text'],
                ['b', 'thin text'],
                ['c', 'bad text'],
                ['a', 'new wording'],
            ]),
            labels
        );
        assert.deepEqual([r.correct, r.vague, r.wrong, r.unlabelled], [1, 1, 1, 1]);
        assert.equal(r.false_accept_rate, 0.333);
    });

    it('a rejected narrative is not a false accept', () => {
        assert.equal(labelReport(run([['c', 'bad text', 'rejected_contradiction']]), labels).wrong, 0);
    });

    it('the gate fails when a narrative labelled wrong is accepted', () => {
        const summary = { cases: 36, rules_correct: 36, by_set: {}, labels: labelReport(run([['c', 'bad text']]), labels) };
        assert.match(gate(summary, { by_set: {} })[0], /labelled wrong: c/);
    });

    it('the committed labels were confirmed and cover every accepted 1.5B narrative', () => {
        const committed = loadLabels('qwen2.5:1.5b');
        assert.equal(committed.size, 27);
        const { results } = require('../eval/results/qwen2.5_1.5b.json');
        assert.equal(labelReport(results, committed).unlabelled, 0);
    });
});
