# ADR 0002: Rules decide and alert; the LLM only narrates

## Status

Accepted, 2026-12-14. Supersedes the decision path in ADR 0001.

## Context

The first version sent each window to a local 1.5B model and then overwrote every decision field (`actual_state`, `is_ilt`, duration) with a deterministic pre-check, because the model got them wrong. In effect, the model contributed a sentence and an invented `confidence_score`. Worse, well control flags were computed only after the model call returned, so a kick indicator waited on a language model, and a hung model stalled everything behind it in an unbounded queue.

## Decision

1. **Deterministic code makes every decision.** SOP rules decide time outside SOP; well control checks raise kick and loss flags. Both run synchronously at ingestion, and alerts go out before any model call.
2. **The LLM is optional and advisory.** It gets only sentences built from the rules' output and returns a short narrative plus the verdict it read. It runs behind a bounded queue with a per-call timeout.
3. **Narratives are checked, and rejected ones are kept for review.** A narrative is discarded if its verdict or wording disagrees with the rules, if it quotes a number (or unit) not in the facts, if it flips a comparison or calls a passed check failed, or if it leaves out a well control flag. The outcome and reason are stored either way.
4. **`confidence_score` is removed.** The model had no basis for it.
5. **A local small model, measured.** `qwen2.5:1.5b` on CPU, chosen for rig hardware with no GPU and intermittent satellite links. The eval (`npm run eval`) is the evidence, and the same harness runs any Ollama model with `--model`.

## Evidence

`eval/results/qwen2.5_1.5b.md`, run 2026-12-14 on a laptop CPU (i7-1165G7, 16 GB, no GPU):

- Rules matched the hand-worked label in 36/36 windows.
- Narratives accepted: 19/24 on the dev set the checks were tuned on, 9/12 on the held-out set.
- Latency after warm-up: p50 1.9 s, p95 4.4 s; about 220 prompt and 36 completion tokens per call.
- Before the checks were tightened, the first run accepted 8 of 24 narratives, and several of those were false (an invented minimum ROP, passed checks described as failed). Those failures are now regression tests.

### Model comparison, 2026-12-15

Same harness, same prompt (version `7e4f2706f8cf`), same laptop CPU:

| Model                    | Dev accepted (24) | Holdout accepted (12) | Main rejection                          | p50   | p95   | First call | Tokens out |
| ------------------------ | ----------------- | --------------------- | --------------------------------------- | ----- | ----- | ---------- | ---------- |
| `qwen2.5:1.5b` (default) | 19                | 8                     | left out a well control flag (6)        | 1.9 s | 3.5 s | 2.3 s      | 34         |
| `qwen2.5:3b`             | 20                | 10                    | verdict wording, flag left out (3 each) | 5.8 s | 8.1 s | 11.4 s     | 53         |
| `llama3.2:3b`            | 12                | 5                     | verdict wording disagreed (13)          | 4.4 s | 6.5 s | 10.2 s     | 36         |

`qwen2.5:1.5b` stays the default: it has the lowest latency. The 3B Qwen first seemed to accept 3 more narratives, but 4 of its accepted answers denied a kick that the rules had flagged. After the check was tightened to require a raised flag to be named and never denied, the counts are 25 (1.5B), 26 (3B Qwen) and 16 (Llama). `llama3.2:3b` is worse on both counts. All of these are acceptance rates; false accepts aren't labelled yet, so none of them is an accuracy figure.

## Consequences

- A model outage, a slow model or a wrong model can't delay an alert or change a stored decision.
- The narrative is useful but not trustworthy enough to act on, and the UI labels it as LLM text. The checks reduce wrong text; they can't prove text right.
- Comparing against a hosted model means adding a generator for that API. The checks and eval stay the same. The trade-off to measure is narrative quality against latency over satellite, cost per window and sending rig data off site.
