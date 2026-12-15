# Eval: qwen2.5:3b

Run 2026-12-15T12:49:03.575Z, prompt version `7e4f2706f8cf`. 36 labelled windows. Rules matched the hand-worked label in 36/36.

The narrative checks were tuned on the dev set. The holdout set was written afterwards and never used for tuning.

| Set | Cases | Narration outcomes | Accepted |
|---|---|---|---|
| dev | 24 | accepted 20, rejected_verdict_mismatch 2, rejected_omitted_well_control 2 | 83 % |
| holdout | 12 | accepted 10, rejected_verdict_mismatch 1, rejected_omitted_well_control 1 | 83 % |

Latency: first call 11390 ms (includes model load); after that p50 5762 ms, p95 8094 ms, max 9016 ms.
Mean tokens per call: 218 prompt, 53 completion.

| Set | Case | Rules | Narration | ms | Model text |
|---|---|---|---|---|---|
| dev | drill-in-sop | ok | accepted | 11390 | All checks passed including WOB of 18 klbs, RPM of 125 rpm, and Flow of 400 gpm. |
| dev | drill-in-sop-at-minimums | ok | accepted | 7247 | The driller's performance checks were within Standard Operating Procedures (SOP) with no lost time reported. All checks passed including WOB of 5 klbs, RPM of 20 rpm, and Flow of 100 gpm. |
| dev | drill-low-wob | ok | rejected_verdict_mismatch | 6036 | The driller failed the WOB check, which was below the minimum required 5 klbs. The RPM and Flow checks were within the standard operating procedures (SOP). |
| dev | drill-low-rpm | ok | rejected_verdict_mismatch | 5553 | The driller failed the RPM check which was below the minimum required. The WOB and Flow checks were within the standard operating procedures (SOP). |
| dev | drill-low-flow | ok | accepted | 5458 | The driller failed the Flow check which was below the minimum 100 gpm, which is outside of Standard Operating Procedures (SOP). |
| dev | drill-all-low | ok | accepted | 5010 | The driller failed the checks for WOB, RPM, and Flow, which were outside the Standard Operating Procedures (SOP). |
| dev | drill-just-below-wob | ok | accepted | 4485 | The driller failed the WOB check, which was below the minimum required 5 klbs. |
| dev | drill-long-window-low | ok | accepted | 7783 | The driller failed the WOB check, which was below the minimum required 5 klbs. There was also an OUTSIDE SOP result for the 3600 s duration, costing about $3000. No other checks were within SOP. |
| dev | conn-short | ok | accepted | 6464 | The driller's performance checks were within Standard Operating Procedures (SOP) with no lost time reported. The Connection time check was 90 seconds, which is within the maximum allowed 180 seconds. |
| dev | conn-at-limit | ok | accepted | 5218 | The driller passed all the checks, including the connection time of 180 seconds which was within the maximum allowed time of 180 seconds. |
| dev | conn-slow-70s | ok | accepted | 4181 | The driller failed the Connection time check, which was > maximum 180 s. |
| dev | conn-slow-420s | ok | accepted | 5758 | The driller failed the Connection time check as it was 600 s which is > maximum 180 s, which is outside the Standard Operating Procedures (SOP). |
| dev | circ-ok | ok | accepted | 4289 | The driller passed all checks within the Standard Operating Procedures (SOP) and did not experience any lost time. |
| dev | circ-low-flow | ok | accepted | 4293 | The driller failed the Flow check, which was below the minimum 100 gpm required. |
| dev | trip-out-normal | ok | accepted | 5101 | The driller's performance checks were within Standard Operating Procedures (SOP) with no lost time reported. There was no trip_out rule to apply. |
| dev | kick-flow-delta | ok | accepted | 5856 | The driller maintained all required checks within the established standards and did not encounter a well control issue. The flow rate was within the acceptable limits. |
| dev | kick-pit-gain | ok | accepted | 6431 | The driller maintained all required checks within the Standard Operating Procedures (SOP) and did not encounter any well control issues. The window for pit gain was within the SOP. However, there was a kick warning. |
| dev | kick-pumps-off-flow | ok | accepted | 5143 | The driller passed all the checks within the Standard Operating Procedures (SOP) and there was no well control flag. |
| dev | kick-while-below-sop | ok | rejected_omitted_well_control | 6143 | The driller failed the WOB check which was below the minimum required. The window for WOB was outside of the Standard Operating Procedures (SOP). |
| dev | pit-volume-steady | ok | accepted | 5791 | All checks passed including WOB of 18 klbs, RPM of 125 rpm, and Flow of 400 gpm. |
| dev | loss-flow | ok | rejected_omitted_well_control | 5800 | All drilling performance checks were within the Standard Operating Procedures (SOP) and no lost time occurred. The WOB, RPM, and Flow checks met the minimum requirements. |
| dev | loss-pit | ok | accepted | 8094 | The driller passed all the checks within the Standard Operating Procedures (SOP) and there was no lost time. The Flow check was within the minimum of 100 gpm. The well control flag for lost circulation was noted separately and did not affect the overall result. |
| dev | small-gain-under-alarm | ok | accepted | 5577 | All checks passed including WOB of 18 klbs, RPM of 125 rpm, and Flow of 400 gpm. |
| dev | conn-slow-and-flowing | ok | accepted | 7611 | The driller failed the Connection time check, which was > maximum 180 s. Additionally, there was a well control flag due to the Flow out exceeding flow in by 30 gpm (limit 25). |
| holdout | h-drill-ok-5s | ok | accepted | 5826 | All checks passed including WOB of 18 klbs, RPM of 125 rpm, and Flow of 400 gpm. |
| holdout | h-drill-flow-95 | ok | accepted | 5762 | The driller failed the Flow check which was below the minimum 100 gpm, which is outside of Standard Operating Procedures (SOP). |
| holdout | h-drill-rpm-19.5 | ok | rejected_verdict_mismatch | 5132 | The driller failed the RPM check which was below the minimum required. The WOB and Flow checks were within the standards. |
| holdout | h-conn-150s | ok | accepted | 6942 | The driller's performance checks were within Standard Operating Procedures (SOP) with no lost time reported. The Connection time check was 150 seconds, which is less than or equal to the maximum allowed 180 seconds. |
| holdout | h-conn-200s | ok | accepted | 5072 | The driller failed the Connection time check as it was 200 s which is greater than the maximum allowed 180 s. |
| holdout | h-circ-flow-99 | ok | accepted | 4253 | The driller failed the Flow check, which was below the minimum of 100 gpm. |
| holdout | h-kick-gain-5.5 | ok | accepted | 6161 | The driller maintained all required parameters within the established standards and did not encounter any well control issues. The window for pit gain was within the SOP. |
| holdout | h-loss-30gpm | ok | accepted | 9016 | The driller's performance checks were within Standard Operating Procedures (SOP) with no lost time. All flow checks were within the required limits, with Flow 400 gpm being ≥ 100 gpm. The well control flag for lost circulation was noted separately and is not related to the SOP result. |
| holdout | h-trip-in | ok | accepted | 5441 | The driller's performance checks were within Standard Operating Procedures (SOP) with no lost time reported. There was no trip_in rule applied to this set of checks. |
| holdout | h-reaming | ok | accepted | 5142 | The driller's performance checks were within Standard Operating Procedures (SOP) with no lost time reported. There was no well control flag mentioned in the facts. |
| holdout | h-drill-wob-low-kick | ok | rejected_omitted_well_control | 5837 | The driller failed the WOB check which was below the minimum required. The window for RPM and Flow checks were within SOP. |
| holdout | h-conn-slow-pit-loss | ok | accepted | 5789 | The driller failed the Connection time check, which was > maximum 180 s. There is also a separate well control flag for lost circulation. |
