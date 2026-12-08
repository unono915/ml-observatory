# 예측 관측소 / Forecast Observatory

Supervised learning on observatory data. Four rounds: two regression rounds (fit `y = slope·x + intercept`,
scored by mean squared error) and two binary classification rounds (place a straight boundary over two
features, scored by accuracy). Each round has visible training days and hidden new days. The score is
earned on the new days only, so a memorizing model that is perfect on training days loses points.

| Contract | Values |
| --- | --- |
| Tasks | Four difficulties, default 2. Difficulty raises the noise on regression values, the share of flipped rain labels, and the target (170, 240, 240, 250 of 400). |
| Train | 100000–199999 |
| Held out | 400000–499999 |
| Showcase | 700000–709999 |
| Public signals | Round, stage, phase, model, the training days, the current training score, slope and intercept (regression) or angle and offset (classification), total and target. New days and their score appear only after `commit`. |
| Actions | Regression: `slope-up`, `slope-down`, `icept-up`, `icept-down`. Classification: `turn-left`, `turn-right`, `shift-in`, `shift-out`. Both: `toggle-model` (straight ↔ memorizer), `commit`. After a reveal: `next`. |
| Settlement | Regression points = 100 × (flat-line MSE − your MSE) / (flat-line MSE − least-squares MSE) on new days, clamped to 0–100. Classification points = 100 × (accuracy − 0.5) / 0.4 on new days, clamped to 0–100. |
| Reward | Round points / 100 on each reveal, plus 1 for a win or −1 for a loss at the end. |
| Terminal verifier | After round 4 the run is won when the total reaches the target. Metrics: rounds, regression and classification points, and how many rounds were filed with the memorizer. |

The informed agent reads only public observations. In regression it greedily takes the step that most lowers
training MSE; in classification it searches the reachable boundary grid for the best training accuracy and
walks to it; it always keeps the straight model. The memorizer baseline switches to the memorizing model and
files at once. The harness random baseline samples legal actions uniformly.

```sh
npx ga env ml-observatory
npx ga arena ml-observatory --split heldout --difficulty 2 --n 8 --policies informed,memorizer,random
```
