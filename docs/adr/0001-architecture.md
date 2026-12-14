# ADR 0001: Asynchronous edge ingestion with TimescaleDB and Prometheus/Grafana

## Status

Accepted, 2026-10-21. Partly superseded by [ADR 0002](0002-rules-decide-llm-narrates.md) (2026-12-14): the LLM no longer sits in the decision path, and the claims in the original "Consequences" section have been corrected below.

## Context

Drilling rigs stream sensor data continuously. Time lost to slow connections or drilling outside SOP often goes unnoticed until post-well review. Cloud inference adds satellite latency, recurring cost and data-governance questions.

## Decision

1. Validate windows synchronously and return `202 Accepted` quickly.
2. Store raw windows and decisions in TimescaleDB hypertables with retention policies.
3. Spool writes to disk when the database is unreachable and replay them later.
4. Instrument with Prometheus and provision Grafana dashboards and alert rules.

## Consequences

- Positive: no cloud inference cost; data stays on the rig; self-pruning storage; dashboards and alerts work out of the box.
- Negative: more moving parts on edge hardware (database, Prometheus, Grafana).

Corrections (2026-12-14): the original version claimed "zero false-positive ILT hallucinations", "sub-50 ms ingestion" and a "bounded" queue. The first was true only because the model's verdict was always overwritten; the second was never measured; the queue was unbounded. ADR 0002 replaces that design.
