// Reads only public observations: the training days and the current line or boundary.
// Greedy fitter: take the adjustment that most improves the training score, keep the
// straight-line model (never memorize), and file once no adjustment helps.
const regMoves = { 'slope-up': [1, 0], 'slope-down': [-1, 0], 'icept-up': [0, 1], 'icept-down': [0, -1] };
const STEP = { slope: 0.1, icept: 0.5, angle: 10, offset: 0.04 };

function regLoss(train, slope, icept) {
  return train.reduce((s, [x, y]) => s + (y - slope * x - icept) ** 2, 0) / train.length;
}
function clsAcc(train, angle, offset) {
  const th = angle * Math.PI / 180, nx = Math.cos(th), ny = Math.sin(th);
  return train.filter(([a, b, l]) => (((a - .5) * nx + (b - .5) * ny - offset > 0) ? 1 : 0) === l).length / train.length;
}

export function act({ observation: o, legal }) {
  const ids = legal.map(({ id }) => id);
  if (ids.includes('next')) return 'next';
  if (o.model !== 'line' && ids.includes('toggle-model')) return 'toggle-model';
  let best = 'commit', bestValue;
  if (o.stage === 'regression') {
    bestValue = -regLoss(o.train, o.slope, o.intercept);
    for (const [id, [ds, di]] of Object.entries(regMoves)) {
      if (!ids.includes(id)) continue;
      const v = -regLoss(o.train, o.slope + ds * STEP.slope, o.intercept + di * STEP.icept);
      if (v > bestValue + 1e-9) { best = id; bestValue = v; }
    }
  } else {
    // Search every reachable boundary, prefer the most central one among ties, then walk to it.
    let target = null;
    for (let a = 0; a < 36; a++) for (let off = -15; off <= 15; off++) {
      const v = clsAcc(o.train, a * STEP.angle, off * STEP.offset) - Math.abs(off) * 1e-4;
      if (!target || v > target.v + 1e-12) target = { a, off, v };
    }
    const a = Math.round(o.angle / STEP.angle), off = Math.round(o.offset / STEP.offset);
    const turn = (target.a - a + 36) % 36;
    if (turn !== 0) best = turn <= 18 ? 'turn-left' : 'turn-right';
    else if (target.off !== off) best = target.off > off ? 'shift-out' : 'shift-in';
  }
  if (ids.includes(best)) return best;
  // Round 1 files only after two adjustments: nudge once, and the greedy step undoes it.
  return ids.includes('commit') ? 'commit' : ids.find((id) => id !== 'wait' && id !== 'toggle-model');
}
