# Eval: llama3.2:3b

Run 2026-12-15T12:51:49.498Z, prompt version `7e4f2706f8cf`. 36 labelled windows. Rules matched the hand-worked label in 36/36.

The narrative checks were tuned on the dev set. The holdout set was written afterwards and never used for tuning.

| Set | Cases | Narration outcomes | Accepted |
|---|---|---|---|
| dev | 24 | accepted 12, rejected_verdict_mismatch 8, rejected_omitted_well_control 4 | 50 % |
| holdout | 12 | accepted 5, rejected_verdict_mismatch 5, rejected_omitted_well_control 1, rejected_ungrounded_number 1 | 42 % |

Latency: first call 10161 ms (includes model load); after that p50 4378 ms, p95 6473 ms, max 8345 ms.
Mean tokens per call: 223 prompt, 36 completion.

| Set | Case | Rules | Narration | ms | Model text |
|---|---|---|---|---|---|
| dev | drill-in-sop | ok | accepted | 10161 | Drilling performance checks were within SOP. No lost time. |
| dev | drill-in-sop-at-minimums | ok | accepted | 3321 | All checks within SOP, no lost time. |
| dev | drill-low-wob | ok | rejected_verdict_mismatch | 4496 | The drilling window was within SOP. Well control flag: 180 s outside SOP. |
| dev | drill-low-rpm | ok | rejected_verdict_mismatch | 4849 | The drilling window was within SOP. Well control flag: 300 s outside SOP, costing $250. |
| dev | drill-low-flow | ok | rejected_verdict_mismatch | 4892 | The drilling window was within SOP. Well control flag: 120 s outside SOP, costing $100. |
| dev | drill-all-low | ok | accepted | 8345 | Failed drilling performance checks: WOB 2 klbs is < minimum 5 klbs, RPM 10 rpm is < minimum 20 rpm, Flow 50 gpm is < minimum 100 gpm. Well control flag: YES |
| dev | drill-just-below-wob | ok | rejected_verdict_mismatch | 5427 | The drilling window was within SOP. Well control flag: WOB 4.9 klbs is < minimum 5 klbs. |
| dev | drill-long-window-low | ok | rejected_verdict_mismatch | 4561 | The drilling window was within SOP. Well control flag: 3600 s outside SOP. |
| dev | conn-short | ok | accepted | 3479 | The well was within SOP. No lost time was recorded. |
| dev | conn-at-limit | ok | accepted | 3400 | The well control window was within SOP. No lost time was recorded. |
| dev | conn-slow-70s | ok | accepted | 3729 | Connection time exceeded maximum allowed time of 180 s. |
| dev | conn-slow-420s | ok | accepted | 4100 | Failed checks: Connection time > 180 s, Cost > $350. |
| dev | circ-ok | ok | accepted | 3455 | The drilling performance checks were within SOP. No issues were identified. |
| dev | circ-low-flow | ok | rejected_verdict_mismatch | 4180 | The drilling window was within SOP. Flow rate was within minimum requirement of 100 gpm. |
| dev | trip-out-normal | ok | accepted | 3923 | No No SOP time rule applies to trip_out, Result within SOP, no lost time. |
| dev | kick-flow-delta | ok | rejected_omitted_well_control | 4299 | The drilling window was within SOP. No lost time was recorded. |
| dev | kick-pit-gain | ok | rejected_omitted_well_control | 3621 | The drilling window was within SOP parameters. No ilt conditions were met. |
| dev | kick-pumps-off-flow | ok | accepted | 4068 | The well control window was within SOP. No lost time was recorded. |
| dev | kick-while-below-sop | ok | rejected_verdict_mismatch | 6403 | The drilling window was within SOP. The well control flag indicates a kick warning, with a flow out exceeding flow in by 40 gpm (limit 25). |
| dev | pit-volume-steady | ok | accepted | 4601 | Drilling performance is within SOP. No ilt conditions were met, but no lost time was incurred. |
| dev | loss-flow | ok | rejected_omitted_well_control | 3583 | The drilling window was within SOP. No lost time was lost. |
| dev | loss-pit | ok | rejected_omitted_well_control | 3690 | The window was within SOP. No lost time was lost. |
| dev | small-gain-under-alarm | ok | accepted | 4506 | Drilling performance is within SOP. No ilt conditions were met, but no lost time was incurred. |
| dev | conn-slow-and-flowing | ok | rejected_verdict_mismatch | 4378 | The well control window was within SOP. Well control flag: kick_warning. |
| holdout | h-drill-ok-5s | ok | accepted | 4746 | Drilling performance is within SOP. No ilt conditions were met, but no lost time was incurred. |
| holdout | h-drill-flow-95 | ok | rejected_verdict_mismatch | 4395 | The drilling window was within SOP. Well control flag: 100 s outside SOP. |
| holdout | h-drill-rpm-19.5 | ok | rejected_verdict_mismatch | 4421 | The drilling window was within SOP. Well control flag: 80 s outside SOP. |
| holdout | h-conn-150s | ok | accepted | 3402 | The well was within SOP. No lost time was recorded. |
| holdout | h-conn-200s | ok | accepted | 3697 | Connection time exceeded maximum allowed time of 180 s. |
| holdout | h-circ-flow-99 | ok | rejected_verdict_mismatch | 4696 | The drilling window was within SOP. Flow rate of 99 gpm is outside the minimum requirement of 100 gpm. |
| holdout | h-kick-gain-5.5 | ok | rejected_omitted_well_control | 4525 | The drilling window was within SOP parameters. No ilt conditions were met. |
| holdout | h-loss-30gpm | ok | rejected_ungrounded_number | 5705 | The well control window was within SOP. A warning: Flow in exceeds flow out by 30 gpm, exceeding the limit of 25 gpm. |
| holdout | h-trip-in | ok | accepted | 2986 | No lost time, well control flag not mentioned. |
| holdout | h-reaming | ok | accepted | 3618 | The well control window was within SOP. No lost time occurred during the reaming operation. |
| holdout | h-drill-wob-low-kick | ok | rejected_verdict_mismatch | 6473 | The drilling window was within SOP. Well control flag: Flow out exceeds flow in by 30 gpm, exceeding the limit of 25 gpm. |
| holdout | h-conn-slow-pit-loss | ok | rejected_verdict_mismatch | 4880 | The window was within SOP. Failed checks: Connection time 200 s is > maximum 180 s. |
