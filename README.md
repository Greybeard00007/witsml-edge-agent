# WITSML Edge Agent

A rig-edge service that ingests drilling telemetry (JSON or WITSML 1.4.1.1 logs), checks each window against the rig's SOP thresholds and a set of well control indicators, stores the result in TimescaleDB, and alerts. An optional local language model (Ollama) then writes a one- or two-sentence explanation for the driller.

**The rules make every decision. The language model never does.** It writes advisory text after the decision is stored and the alert has gone out. Its text is checked against the rules' facts and thrown away if it disagrees with them (see [How the LLM is kept honest](#how-the-llm-is-kept-honest)). If Ollama is slow, down or wrong, nothing that matters changes.

## What it computes

| Output                            | How                                                                                                                                                                      | Where                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| Time outside SOP ("ILT")          | Average WOB, RPM and flow against per-rig minimums while drilling; flow while circulating; connection time against a maximum. Duration comes from the sample timestamps. | `src/services/rules.js`        |
| Kick indicators                   | Flow out exceeding flow in, pit volume gain across the window, flow with pumps off, gas with a flow increase                                                             | `src/utils/wellcontrol.js`     |
| Losses                            | Flow in exceeding flow out, pit volume loss                                                                                                                              | `src/utils/wellcontrol.js`     |
| Washout / packoff risk            | SPP change against the same rig's previous window at a similar flow rate                                                                                                 | `src/utils/wellcontrol.js`     |
| ROP, MSE                          | Measured ROP from depth progression (null when not measurable); Teale MSE using measured surface torque when sent, otherwise the Pessier–Fear estimate                   | `src/utils/mechanics.js`       |
| MSE trend, stick-slip, trip speed | MSE against the best on this bit run; surface stick-slip index; swab/surge flag when a trip exceeds the rig's speed limit                                                | `src/utils/drilling-trends.js` |

These are surveillance flags for a person to check. They are not kill calculations. Every formula, unit and constant is listed for hand-checking in [docs/VERIFICATION.md](docs/VERIFICATION.md). All thresholds live in the per-rig SOP profile (`src/config.js` has the defaults).

## Architecture

```mermaid
flowchart LR
    P["Rig aggregator / simulator"] -->|"JSON or WITSML 1.4.1.1 XML"| V["Validate (Zod)<br/>units converted"]
    V --> B[("TimescaleDB<br/>telemetry_batches")]
    V --> R["Rules + well control<br/>(deterministic)"]
    S["SOP profiles<br/>(per rig)"] --> R
    R --> D[("ai_decisions")]
    R --> A["Alerts / webhook"]
    R --> E["SSE dashboard"]
    R -->|"bounded queue"| N["Narrator<br/>Ollama, timeout"]
    N --> C{"Checks:<br/>verdict, numbers,<br/>direction, omissions"}
    C -->|"accepted or rejected + reason"| D
    C --> E
    B -. "DB down" .-> SP["Disk spool<br/>(replays with original timestamps)"]
    D --> G["Prometheus / Grafana"]
```

Steps 1 to 4 (store, decide, store, alert) finish before the model is called. More detail is in [docs/architecture.md](docs/architecture.md) and the ADRs in [docs/adr](docs/adr).

## How the LLM is kept honest

The model sees only sentences built from the rules' output (the result, failed and passed checks, any well control flag), never raw telemetry text. It must return `{"verdict", "narrative"}`. The narrative is rejected if:

1. the verdict, or wording such as "outside SOP", disagrees with the rules,
2. it quotes a number that isn't in the facts, or with a different unit,
3. it flips a comparison or calls a passed check failed (or the reverse),
4. it leaves out a well control flag,
5. it is malformed, empty or too long, or the call times out.

Accepted and rejected outcomes are both stored (`narration_status`), streamed and written to the audit log. Each also records the prompt version (a hash of the system prompt and the facts template) and the prompt and completion tokens (`witsml_narration_tokens_total`). After 3 timeouts in a row narration pauses for 5 minutes (`skipped_circuit_open`), so a hung model can't cost a timeout on every window.

### Eval

`npm run eval` runs 36 labelled windows through the rules and the model. The labels were worked out by hand. The narrative checks were tuned on 24 of them (dev); the other 12 (holdout) were written afterwards and never used for tuning. Results for `qwen2.5:1.5b` on a laptop CPU (Intel i7-1165G7, 16 GB, no GPU), 2026-12-15, prompt version `7e4f2706f8cf`:

|                                        | Dev (24)  | Holdout (12) |
| -------------------------------------- | --------- | ------------ |
| Rules match the hand-worked label      | 24        | 12           |
| Narratives accepted                    | 19 (79 %) | 8 (67 %)     |
| Rejected: left out a well control flag | 2         | 4            |
| Rejected: verdict wording disagreed    | 2         | 0            |
| Rejected: contradiction                | 1         | 0            |

Latency after the first call: p50 1.9 s, p95 3.5 s. About 218 prompt and 34 completion tokens per call.

**The model is not perfectly repeatable, even at temperature 0 on CPU.** The previous run, on 2026-12-14, accepted 9 holdout narratives. In this run one holdout case (`h-drill-wob-low-kick`) came back shorter and left out the kick warning, and the check rejected it. Every earlier narrative still gets the same verdict from the current checks. Treat a one-case difference as noise; the 10-point eval gate is set wider than that. The full per-case table, including every model answer, is in [eval/results/qwen2.5_1.5b.md](eval/results/qwen2.5_1.5b.md).

#### Three local models, same harness, same prompt

All on the same laptop CPU, 2026-12-15, prompt version `7e4f2706f8cf`. Every model got the rules' 36/36 facts; only the narration differs.

| Model                    | Dev accepted (24) | Holdout accepted (12) | Main rejection                          | p50   | p95   | First call | Tokens out |
| ------------------------ | ----------------- | --------------------- | --------------------------------------- | ----- | ----- | ---------- | ---------- |
| `qwen2.5:1.5b` (default) | 19                | 8                     | left out a well control flag (6)        | 1.9 s | 3.5 s | 2.3 s      | 34         |
| `qwen2.5:3b`             | 20                | 10                    | verdict wording, flag left out (3 each) | 5.8 s | 8.1 s | 11.4 s     | 53         |
| `llama3.2:3b`            | 12                | 5                     | verdict wording disagreed (13)          | 4.4 s | 6.5 s | 10.2 s     | 36         |

`qwen2.5:3b` first appeared to get 3 more narratives through (30 of 36 against 27), at three times the latency. `llama3.2:3b` is slower than the default and worse: it mostly calls a within-SOP window "outside SOP", or the reverse, and the check rejects it. The default stays `qwen2.5:1.5b`, because narration is optional text behind the alert and a rig box has no GPU. That choice is confirmed by the check below.

**After tightening the well control check**, a regrade of the same stored answers, with no model called (`eval/results/regrade-2026-12-15-named-flags.json`):

| Model          | Accepted before | Accepted after | What was let through before                                                                          |
| -------------- | --------------- | -------------- | ---------------------------------------------------------------------------------------------------- |
| `qwen2.5:1.5b` | 27              | 25             | "The well control flag was a separate warning." on both lost-circulation windows                     |
| `qwen2.5:3b`   | 30              | 26             | **"did not encounter any well control issues" on four kick windows, one of them in the holdout set** |
| `llama3.2:3b`  | 17              | 16             | "within SOP. No lost time was recorded." on a kick window                                            |

A raised flag now has to be named (kick, losses, washout, pack-off or ECD), and saying there was no flag is a contradiction. The 3B Qwen's apparent lead was mostly false accepts of this kind, and after the fix it accepts one more narrative than the 1.5B. I wrote the rule from dev-set answers only. It also rejects one holdout answer, which is the rule generalising, not tuning on holdout.

**These are acceptance rates, not accuracy.** A narrative that passes the checks can still be vague or misleading. How many accepted narratives are actually wrong (the false-accept rate) hasn't been labelled yet, for any model.

#### Are the accepted narratives right?

Acceptance means the checks found nothing wrong. It doesn't mean the text is right. So every narrative `qwen2.5:1.5b` had accepted was labelled by hand in `eval/labels/qwen2.5_1.5b.json`, using three labels:

- **correct:** accurate and names what matters;
- **vague:** accurate, but leaves out the number or misnames the operation;
- **wrong:** misleading enough that a driller could take the wrong message.

Claude suggested the labels and the repo owner confirmed them unchanged.

| Accepted narratives              | Correct | Vague | Wrong | False-accept rate |
| -------------------------------- | ------- | ----- | ----- | ----------------- |
| Before the named-flag check (27) | 20      | 5     | 2     | 7.4 %             |
| After it (25)                    | 20      | 5     | 0     | 0 %               |

The two wrong ones were "The well control flag was a separate warning." on lost-circulation windows. The eval gate now fails if a narrative labelled wrong is ever accepted again. **The labels cover these exact texts only:** a new run that words an answer differently produces unlabelled text, and the runner counts it as unlabelled rather than guessing. The 5 vague ones are still accepted. They are true, but they leave out a number or call a trip "drilling".

What the eval does not show: the checks reduce wrong narratives, they can't prove one right. Some accepted text is vague (for example, "the well control flag was a separate warning"), and trips get described as "drilling performance checks". The first run, before the checks were tightened, accepted 8 narratives of which several were false. That run is why checks 1, 3 and 4 exist.

## Quick start

### Docker Compose

```bash
git clone https://github.com/Greybeard00007/witsml-edge-agent.git
cd witsml-edge-agent
cp .env.example .env      # set DB_PASSWORD, GRAFANA_ADMIN_PASSWORD, and EDGE_API_KEY
docker compose up -d --build
```

| Service     | Port           | Notes                                                                        |
| ----------- | -------------- | ---------------------------------------------------------------------------- |
| Agent       | 3000           | Dashboard, API, `/metrics`. Published on all interfaces: set `EDGE_API_KEY`. |
| TimescaleDB | 127.0.0.1:5432 | Postgres 15. Schema applied by the agent's migrations on startup.            |
| Prometheus  | 127.0.0.1:9090 | Alert rules in `alert.rules.yml`                                             |
| Grafana     | 127.0.0.1:3001 | Provisioned datasources and dashboard                                        |

Ollama runs on the host (`ollama pull qwen2.5:1.5b`), and the container reaches it at `host.docker.internal`. Leave `OLLAMA_BASE_URL` unset in `.env`: set to `127.0.0.1`, it points the container at itself and narration reports unavailable. Without it the agent works normally and reports narration as unavailable. Set `NARRATION_ENABLED=false` to turn narration off.

### Local Node

Needs Node 22 or later and a reachable TimescaleDB.

```bash
cp .env.example .env   # set DB_PASSWORD; DB_HOST=localhost
npm ci
npm start
npm run simulate       # send one window of each scenario
```

### Tests

```bash
npm test               # 103 tests, about 1 s, no database or model needed
npm run lint
npm run format:check
npm run eval           # needs Ollama with the model pulled
```

## Security

This is a demo-grade edge service. With `EDGE_API_KEY` unset, write endpoints are open and the dashboard shows "Writes: open (demo)". Set the key before exposing port 3000. Read endpoints (`/api/decisions`, `/api/stats`, `/metrics`) stay open by design. Put the agent behind a reverse proxy with TLS if it leaves the rig network, and set `TRUST_PROXY`.

## API

The full list is at `/api/docs` and `/openapi.json`. The main routes:

| Method        | Path                                           | Purpose                                                                                                                                                |
| ------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST`        | `/api/v1/telemetry`                            | JSON window in oilfield units. `active_operation`: drilling, connection, circulating, trip_in, trip_out, reaming, other. Windows up to 1 h.            |
| `POST`        | `/api/v1/witsml/xml?rig_id=&active_operation=` | WITSML 1.4.1.1 `<logs>` document. Units read from `unitList` or `logCurveInfo` and converted; unknown units are rejected. WITSML 2.0 is not supported. |
| `GET`, `POST` | `/api/sops`                                    | Read or update the default or a rig's SOP profile (validated ranges).                                                                                  |
| `GET`         | `/api/decisions`, `/api/decisions/export`      | Recent decisions; CSV or JSON export                                                                                                                   |
| `GET`         | `/api/stream`                                  | Server-sent events: `assessment`, then `narration`                                                                                                     |
| `GET`         | `/ready`                                       | 200 when decisions can be stored, 503 when the database is down                                                                                        |

## Configuration

See [.env.example](.env.example). Per-rig thresholds are set through `POST /api/sops` and stored in the database. The default profile is stored in `DATA_DIR`.

## License

MIT. See [LICENSE](LICENSE).
