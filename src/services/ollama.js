'use strict';

/**
 * Minimal Ollama client for narration: one /api/chat call, JSON mode, temperature 0.
 * The facts are the only content the model sees; telemetry free text never reaches it.
 */

const SYSTEM_PROMPT = [
    'You explain drilling performance checks to a driller.',
    'The facts are already decided. Do not add, change or compute any number, and do not invent limits.',
    'Reply with JSON only: {"verdict": "ilt" or "no_ilt", "narrative": "<one or two short sentences>"}.',
    'verdict is "ilt" when the Result line says OUTSIDE SOP and "no_ilt" when it says WITHIN SOP.',
    'If OUTSIDE SOP, name only the failed checks. If WITHIN SOP, say the window was within SOP.',
    'If there is a well control flag, mention it as a separate warning.',
    'Quote numbers exactly as written in the facts, with their units.',
].join(' ');

function createOllamaGenerator({ baseUrl, model }) {
    return async function generate(facts, signal) {
        const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
                model,
                stream: false,
                format: 'json',
                keep_alive: '24h',
                options: { temperature: 0, num_predict: 160, num_ctx: 1024 },
                messages: [
                    { role: 'system', content: SYSTEM_PROMPT },
                    { role: 'user', content: `Facts:\n- ${facts.join('\n- ')}` },
                ],
            }),
        });
        if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
        const body = await res.json();
        let output;
        try {
            output = JSON.parse(body.message?.content ?? '');
        } catch {
            output = null;
        }
        return { output, prompt_tokens: body.prompt_eval_count, completion_tokens: body.eval_count };
    };
}

async function checkOllamaHealth({ baseUrl, model }) {
    const start = Date.now();
    try {
        const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/tags`, { signal: AbortSignal.timeout(2500) });
        const body = res.ok ? await res.json() : { models: [] };
        const installed = (body.models || []).some((m) => m.name === model);
        return { ok: res.ok && installed, model, model_installed: installed, latency_ms: Date.now() - start };
    } catch (err) {
        return { ok: false, model, latency_ms: Date.now() - start, error: err.message };
    }
}

module.exports = { createOllamaGenerator, checkOllamaHealth, SYSTEM_PROMPT };
