# Hand-check sheet

Every number the agent computes, with units and constants, so it can be checked by hand. The worked values are asserted in the tests named in the last column. Defaults come from `DEFAULT_SOP` in `src/config.js` and can be changed per rig.

## Time outside SOP (`src/services/rules.js`)

| Quantity                | Formula                                                                  | Units          | Worked example                  | Test                |
| ----------------------- | ------------------------------------------------------------------------ | -------------- | ------------------------------- | ------------------- |
| Sample span             | (last sample − first sample) + interval, capped at the window length     | s              | 30 samples at 10 s → 300 s      | `rules.test.js`     |
| Drilling outside SOP    | any of avg WOB < 5, avg RPM < 20, avg flow < 100; duration = sample span | klbs, rpm, gpm | WOB 2 klbs over 3600 s → 3600 s | `rules.test.js`     |
| Connection outside SOP  | span > 180; duration = span − 180                                        | s              | 250 s → 70 s                    | `rules.test.js`     |
| Circulating outside SOP | avg flow < 100; duration = span                                          | gpm            | 60 gpm for 60 s → 60 s          | `rules.test.js`     |
| Cost                    | duration × day rate / 86,400                                             | USD            | 180 s at $72,000/day → $150.00  | `mechanics.test.js` |

A value exactly at the minimum passes (≥).

## Mechanics (`src/utils/mechanics.js`)

| Quantity                 | Formula                                                                                | Units  | Worked example                                                      | Test                |
| ------------------------ | -------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------- | ------------------- |
| ROP                      | (last hole depth − first) / elapsed hours; null if depth didn't increase or one sample | ft/hr  | 10 ft in 0.1 h → 100 ft/hr                                          | `mechanics.test.js` |
| Bit area                 | π (D/2)²                                                                               | in²    | 8.5 in → 56.745 in²                                                 |                     |
| Torque (estimate)        | μ · D · WOB / 36 (Pessier–Fear)                                                        | ft·lbf | 0.35 · 8.5 · 18,000 / 36 = 1,487.5                                  | `mechanics.test.js` |
| MSE (Teale 1965)         | WOB/A + 120 π N T / (A · ROP)                                                          | psi    | 18 klbs, 120 rpm, 60 ft/hr, estimated T → 317.2 + 19,764.7 = 20,082 | `mechanics.test.js` |
| MSE with measured torque | same, T = surface torque × 1000                                                        | psi    | 10 klbf·ft → 133,189                                                | `mechanics.test.js` |

Surface torque includes string friction, so MSE from it is an upper bound on bit MSE.

## Well control flags (`src/utils/wellcontrol.js`)

| Flag            | Rule                                                           | Default   | Test                                    |
| --------------- | -------------------------------------------------------------- | --------- | --------------------------------------- |
| Kick: flow      | avg flow out − avg flow in ≥ limit                             | 25 gpm    | 430 vs 400 → kick                       |
| Kick: pit       | pit volume: max − first ≥ alarm; pit gain channel: max ≥ alarm | 5 bbl     | 620 → 626 → kick; steady 620.5 → normal |
| Kick: pumps off | flow in < 10 and flow out ≥ 15                                 | gpm       | 0 in, 20 out → kick                     |
| Kick: gas       | max gas ≥ alarm and flow out − in ≥ 10                         | 500 units |                                         |
| Losses          | flow in − flow out ≥ 25, or first − min pit volume ≥ 5         | gpm, bbl  | 360 vs 400 → loss                       |
| Washout risk    | SPP down ≥ 15 % vs previous window at flow within ±10 %        | %         | 3000 → 2400 psi → washout               |
| Packoff risk    | SPP up ≥ 15 % on the same basis                                | %         | 3000 → 3600 psi → packoff               |
| ECD limit       | max ECD ≥ configured limit (off by default)                    | ppg       | 16.8 with limit 16.5 → flag             |

All in `wellcontrol.test.js`.

## Trends (`src/utils/drilling-trends.js`)

| Quantity         | Formula                                                                          | Worked example                    | Test                      |
| ---------------- | -------------------------------------------------------------------------------- | --------------------------------- | ------------------------- |
| MSE ratio        | MSE / lowest MSE on this bit run (reset on trip_in / trip_out); flagged at ≥ 1.5 | 20,000 then 32,000 → 1.6, flagged | `drilling-trends.test.js` |
| Stick-slip index | (max − min) / (2 · mean) of surface rpm or torque; 0.45 moderate, 0.8 severe     | 80/120/160 rpm → 0.33             | `drilling-trends.test.js` |
| Trip speed       | fastest \|Δ bit depth\| / Δt between consecutive samples                         | 25 ft in 10 s → 150 ft/min        | `drilling-trends.test.js` |
| Swab / surge     | trip speed > 90 ft/min on trip_out / trip_in only                                | 150 ft/min trip_out → swab        | `drilling-trends.test.js` |

## Unit conversion (`src/utils/units.js`)

| From                | To      | Factor                       | Test                 |
| ------------------- | ------- | ---------------------------- | -------------------- |
| m                   | ft      | 3.28084                      | `witsml-xml.test.js` |
| kPa / bar / MPa     | psi     | 0.145038 / 14.5038 / 145.038 |                      |
| L/min, m³/min, m³/s | gpm     | 0.264172, 264.172, 15,850.3  |                      |
| kN                  | klbf    | 0.224809                     |                      |
| m³                  | bbl     | 6.28981                      |                      |
| g/cm³ (sg)          | ppg     | 8.34540                      |                      |
| kN·m                | klbf·ft | 0.737562                     |                      |

The metric WITSML fixture (`tests/fixtures/witsml-1411-metric.xml`) converts to 10,000 ft, 2,850 psi, 400 gpm, 240 klbs hook load, 18 klbs WOB and 620 bbl, which you can check against the values above.

## Eval labels

The 36 labelled windows in `eval/cases.js` were worked out by hand from the defaults above. `tests/eval-cases.test.js` fails if the rules ever disagree with one.
