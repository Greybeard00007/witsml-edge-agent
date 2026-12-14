# Eval: qwen2.5:1.5b

Run 2026-12-14T21:19:42.018Z. 36 labelled windows. Rules matched the hand-worked label in 36/36.

The narrative checks were tuned on the dev set. The holdout set was written afterwards and never used for tuning.

| Set | Cases | Narration outcomes | Accepted |
|---|---|---|---|
| dev | 24 | accepted 19, rejected_contradiction 1, rejected_verdict_mismatch 2, rejected_omitted_well_control 2 | 79 % |
| holdout | 12 | accepted 9, rejected_omitted_well_control 3 | 75 % |

Hardware: laptop, Intel i7-1165G7 (4 cores), 16 GB RAM, integrated graphics, so Ollama ran on CPU.

Latency: first call 1685 ms (includes model load); after that p50 1934 ms, p95 4419 ms, max 4984 ms.
Mean tokens per call: 218 prompt, 36 completion.

| Set | Case | Rules | Narration | ms | Model text |
|---|---|---|---|---|---|
| dev | drill-in-sop | ok | accepted | 1685 | The drilling performance checks were WITHIN SOP. |
| dev | drill-in-sop-at-minimums | ok | accepted | 3449 | All checks passed, including WOB 5 klbs ≥ minimum 5 klbs, RPM 20 rpm ≥ minimum 20 rpm, and Flow 100 gpm ≥ minimum 100 gpm. |
| dev | drill-low-wob | ok | accepted | 2011 | Failed check: WOB 3 klbs is < minimum 5 klbs. |
| dev | drill-low-rpm | ok | accepted | 1848 | Failed RPM 12 rpm is < minimum 20 rpm. |
| dev | drill-low-flow | ok | accepted | 2082 | Failed check: Flow 80 gpm is < minimum 100 gpm. |
| dev | drill-all-low | ok | accepted | 3342 | Failed checks: WOB 2 klbs is < minimum 5 klbs; RPM 10 rpm is < minimum 20 rpm; Flow 50 gpm is < minimum 100 gpm. |
| dev | drill-just-below-wob | ok | accepted | 2092 | Failed check: WOB 4.9 klbs is < minimum 5 klbs. |
| dev | drill-long-window-low | ok | accepted | 2001 | Failed check: WOB 3 klbs is < minimum 5 klbs. |
| dev | conn-short | ok | accepted | 2059 | The connection time of 90 seconds is within the maximum allowed limit of 180 seconds. |
| dev | conn-at-limit | ok | accepted | 2039 | The connection time of 180 seconds is within the maximum allowed limit of 180 seconds. |
| dev | conn-slow-70s | ok | accepted | 1796 | Connection time 250 s is > maximum 180 s. |
| dev | conn-slow-420s | ok | accepted | 1754 | Connection time 600 s is > maximum 180 s. |
| dev | circ-ok | ok | rejected_contradiction | 1952 | The flow rate check was WITHIN SOP, but the minimum flow rate was not met. |
| dev | circ-low-flow | ok | accepted | 1746 | Failed check: Flow rate is < minimum 100 gpm. |
| dev | trip-out-normal | ok | accepted | 1688 | The drilling performance checks were within the standard operating procedure (SOP). |
| dev | kick-flow-delta | ok | rejected_verdict_mismatch | 2701 | The check for flow out exceeding flow in by 35 gpm (limit 25) was outside the specified limits. |
| dev | kick-pit-gain | ok | rejected_verdict_mismatch | 1537 | The check for pit gain was outside the SOP window. |
| dev | kick-pumps-off-flow | ok | rejected_omitted_well_control | 1893 | The check for flow with pumps off was OUTSIDE SOP. |
| dev | kick-while-below-sop | ok | accepted | 4419 | Failed checks: WOB 3 klbs < minimum 5 klbs. Passed checks: RPM 125 rpm ≥ minimum 20 rpm; Flow 400 gpm ≥ minimum 100 gpm. Well control flag: kick_warning. Flow out exceeds flow in by 40 gpm (limit 25). |
| dev | pit-volume-steady | ok | accepted | 1652 | The drilling performance checks were WITHIN SOP. |
| dev | loss-flow | ok | accepted | 1610 | The well control flag was a separate warning. |
| dev | loss-pit | ok | accepted | 1685 | The well control flag was a separate warning. |
| dev | small-gain-under-alarm | ok | accepted | 1671 | The drilling performance checks were WITHIN SOP. |
| dev | conn-slow-and-flowing | ok | rejected_omitted_well_control | 2171 | Connection time 250 s is > maximum 180 s. |
| holdout | h-drill-ok-5s | ok | accepted | 1681 | The drilling performance checks were WITHIN SOP. |
| holdout | h-drill-flow-95 | ok | accepted | 2227 | Failed check: Flow 95 gpm is < minimum 100 gpm. |
| holdout | h-drill-rpm-19.5 | ok | accepted | 2095 | Failed RPM check: 19.5 rpm < minimum 20 rpm. |
| holdout | h-conn-150s | ok | accepted | 2147 | The connection time of 150 seconds is within the maximum allowed limit of 180 seconds. |
| holdout | h-conn-200s | ok | accepted | 1833 | Connection time 200 s is > maximum 180 s. |
| holdout | h-circ-flow-99 | ok | accepted | 1727 | Failed check: Flow rate is < minimum 100 gpm. |
| holdout | h-kick-gain-5.5 | ok | rejected_omitted_well_control | 1934 | The check results were within the specified limits. |
| holdout | h-loss-30gpm | ok | rejected_omitted_well_control | 1749 | The flow rate checks were within the specified limits. |
| holdout | h-trip-in | ok | accepted | 1644 | The drilling performance checks were within the standard operating procedure (SOP). |
| holdout | h-reaming | ok | accepted | 1598 | The drilling performance checks were within the standard operating procedure (SOP). |
| holdout | h-drill-wob-low-kick | ok | accepted | 4984 | Failed checks: WOB 1 klbs < minimum 5 klbs. Passed checks: RPM 125 rpm ≥ minimum 20 rpm; Flow 400 gpm ≥ minimum 100 gpm. Well control flag kick_warning: Flow out exceeds flow in by 30 gpm (limit 25). |
| holdout | h-conn-slow-pit-loss | ok | rejected_omitted_well_control | 2064 | Connection time 200 s is > maximum 180 s. |
