# Architecture

## Purpose

Ingest drilling telemetry at the rig edge, decide deterministically whether each window is within the rig's SOP, flag well control indicators, store and alert immediately, and add an optional plain-language narrative from a local model that can't change any of it.

## Components

| Module                                                           | Responsibility                                                                                             |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/index.js`                                                   | Builds real dependencies, runs migrations (retrying until the DB is up), loads rig SOPs, starts the server |
| `src/app.js`                                                     | Express app factory; every dependency injected (tests use a fake DB and fake model)                        |
| `src/schemas.js`                                                 | Zod schemas: ID pattern, operation enum, physical ranges, window rules, SOP update ranges                  |
| `src/config.js`                                                  | Environment settings and the default SOP profile (all thresholds)                                          |
| `src/routes/telemetry.js`                                        | JSON and WITSML XML ingestion                                                                              |
| `src/utils/witsml-xml.js`, `units.js`                            | WITSML 1.4.1.1 parsing; unit conversion into oilfield units                                                |
| `src/services/pipeline.js`                                       | Store batch, assess, store decision, alert, stream, queue narration                                        |
| `src/services/assessment.js`                                     | Combines rules, mechanics, well control and trends into one decision                                       |
| `src/services/rules.js`                                          | SOP rules: the only source of `is_ilt` and its duration                                                    |
| `src/utils/mechanics.js`, `wellcontrol.js`, `drilling-trends.js` | ROP/MSE/cost; kick/loss/SPP/ECD flags; MSE trend, stick-slip, trip speed                                   |
| `src/services/narrator.js`, `ollama.js`                          | Bounded narration queue, timeout, narrative checks; Ollama `/api/chat` client                              |
| `src/services/db.js`, `migrations/`                              | TimescaleDB access; numbered migrations are the only schema source                                         |
| `src/services/sop-store.js`                                      | Default profile in `DATA_DIR`; per-rig profiles in `rig_sops`, reloaded at startup                         |
| `src/utils/spooler.js`                                           | Disk spool when the DB is down; dead-letter after repeated failures                                        |
| `src/utils/cloud-sync.js`                                        | Paged replication by id with a persisted checkpoint                                                        |
| `src/utils/alerter.js`, `audit-log.js`, `metrics.js`             | Webhook alerts; JSONL audit; Prometheus metrics with bounded labels                                        |

## Flow of one window

1. Rate limit, API key (if configured), Zod validation. Invalid input gets a 400 with the issue list. Nothing is stored.
2. Raw window inserted into `telemetry_batches`, stamped with the window end. On DB failure it goes to the spool.
3. `buildAssessment` runs the rules, mechanics, well control and trend checks. No I/O, no model.
4. Decision inserted into `ai_decisions` (window-end timestamp), or spooled.
5. Alert dispatched (well control flags always; time outside SOP above `ALERT_MIN_ILT_SECONDS`), SSE `assessment` event, audit entry.
6. Narration queued if there's room (`NARRATION_QUEUE_MAX`), else recorded as `skipped_queue_full`.
7. The narrator calls Ollama with a timeout, checks the answer, updates `narrative` and `narration_status`, and sends an SSE `narration` event.

The HTTP response (202) is returned after step 6 and includes the rule verdict.

## Data

- `telemetry_batches`: raw windows as JSONB, 30-day retention.
- `ai_decisions`: one row per window, 90-day retention. `justification` is the rules' text; `narrative` is the model's checked text or null. `confidence_score` and `bit_wear_pct` are deprecated and no longer written.
- `rig_sops`: per-rig profile, including the whole profile as JSONB.
- `schema_migrations`: applied migration files.

## Failure behaviour

| Failure                     | Behaviour                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| Ollama down or slow         | Decisions and alerts unaffected; narration `unavailable` or `timeout`; `/ready` stays 200 |
| Ollama wrong                | Narrative rejected with a reason; decision unchanged                                      |
| Narration backlog           | Queue capped; extra windows skipped for narration only                                    |
| DB down                     | Writes spooled to disk (cap 1000, dropped count reported); reads return 503; `/ready` 503 |
| DB rejects a record forever | Moved to `edge-spool.dead.jsonl` after 5 attempts                                         |
| Cloud endpoint down         | Checkpoint not advanced; retried next trigger                                             |
