// 예측 관측소 — shared rules for the browser and the headless environment.
// Stage 1 (rounds 1-2): fit a line y = slope·x + intercept, scored by mean squared error (MSE).
// Stage 2 (rounds 3-4): place a linear decision boundary over two features, scored by accuracy.
// Every round keeps training days (visible) apart from new days (hidden until the forecast is filed),
// so the train score and the new-day score can disagree. The "memorize" model makes that gap obvious.
(() => {
  const config = {
    version: 1,
    domain: 'Supervised learning on observatory data: simple linear regression (MSE) and linear binary classification (accuracy), with a train / new-day split',
    browserTier: 2,
    tiers: {
      1: { noise: 0.6, flip: 0.05, target: 170 },
      2: { noise: 1.0, flip: 0.12, target: 240 },
      3: { noise: 1.3, flip: 0.15, target: 240 },
      4: { noise: 1.6, flip: 0.18, target: 250 },
    },
    rounds: [
      { kind: 'reg', key: 'r1', xr: [0, 20], yr: [0, 36], slope: [0.9, 1.3], icept: [5, 9], sd: 1.7,
        slopeStep: 0.1, icStep: 0.5, nTrain: 8, nTest: 6 },
      { kind: 'reg', key: 'r2', xr: [0, 10], yr: [0, 14], slope: [-1.1, -0.7], icept: [10.5, 12.5], sd: 0.9,
        slopeStep: 0.1, icStep: 0.5, nTrain: 8, nTest: 6 },
      { kind: 'cls', key: 'c1', x1r: [40, 100], x2r: [995, 1025], angle: [312, 342], nTrain: 14, nTest: 12 },
      { kind: 'cls', key: 'c2', x1r: [0, 10], x2r: [-8, 4], angle: [288, 318], nTrain: 14, nTest: 12 },
    ],
    angleStep: 10,
    offsetStep: 0.04,
    offsetMax: 15,
    curveCap: 999,
    // Each round allows this many actions before the forecast files itself; three idle
    // turns on a result card move on. Every run ends within 4 x (45 + 3) steps.
    roundBudget: 45, revealWaits: 3,
  };

  const r3 = (v) => Math.round(v * 1000) / 1000;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const clone = (v) => JSON.parse(JSON.stringify(v));

  function taskTools(S) {
    const rand = () => {
      S._rng = (S._rng + 0x6d2b79f5) >>> 0;
      let word = S._rng;
      word = Math.imul(word ^ (word >>> 15), word | 1);
      word ^= word + Math.imul(word ^ (word >>> 7), word | 61);
      return ((word ^ (word >>> 14)) >>> 0) / 4294967296;
    };
    return { rand };
  }
  const uniform = (tools, lo, hi) => lo + tools.rand() * (hi - lo);
  function normal(tools) {
    const u = Math.max(1e-9, tools.rand()), v = tools.rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // ---------- regression maths ----------
  const lineAt = (R, x) => R.k * R.slopeStep * x + R.m * R.icStep;
  // Lagrange polynomial through every training point: zero training error, wild between points.
  function curveAt(R, x) {
    const pts = R.train;
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      let term = pts[i][1];
      for (let j = 0; j < pts.length; j++) if (j !== i) term *= (x - pts[j][0]) / (pts[i][0] - pts[j][0]);
      sum += term;
    }
    return sum;
  }
  const predictReg = (R, x) => R.model === 'curve' ? curveAt(R, x) : lineAt(R, x);
  const mse = (R, pts, f = (x) => predictReg(R, x)) =>
    Math.min(config.curveCap, pts.reduce((s, [x, y]) => s + (y - f(x)) ** 2, 0) / pts.length);
  function ols(pts) {
    const n = pts.length;
    const mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
    let sxy = 0, sxx = 0;
    for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
    const a = sxy / sxx;
    return { a, b: my - a * mx, my };
  }

  // ---------- classification maths (points live in the unit square) ----------
  function normalOf(R) {
    const th = (R.a * config.angleStep) * Math.PI / 180;
    return [Math.cos(th), Math.sin(th)];
  }
  function rawSide(R, p) {
    const [nx, ny] = normalOf(R);
    return (p[0] - 0.5) * nx + (p[1] - 0.5) * ny - R.o * config.offsetStep > 0 ? 1 : 0;
  }
  // The player places the boundary; which side means rain is learned from the training days,
  // as a fitted classifier would. A clean split can never score 0%, and new days are judged
  // with the side chosen from the training days alone.
  function rainSign(R) {
    const right = R.train.filter((p) => rawSide(R, p) === p[2]).length;
    return right * 2 < R.train.length ? -1 : 1;
  }
  function lineSide(R, p) {
    const side = rawSide(R, p);
    return rainSign(R) < 0 ? 1 - side : side;
  }
  function nearest(R, p) {
    let best = 0, dist = Infinity;
    for (const q of R.train) {
      const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
      if (d < dist) { dist = d; best = q[2]; }
    }
    return best;
  }
  const predictCls = (R, p) => R.model === 'curve' ? nearest(R, p) : lineSide(R, p);
  const accuracy = (R, pts) => pts.filter((p) => predictCls(R, p) === p[2]).length / pts.length;

  // ---------- data generation ----------
  function makeReg(spec, tools, tier) {
    const a = uniform(tools, ...spec.slope), b = uniform(tools, ...spec.icept);
    const sd = spec.sd * tier.noise;
    const [x0, x1] = spec.xr, span = x1 - x0;
    const point = (x) => [r3(x), r3(clamp(a * x + b + normal(tools) * sd, spec.yr[0] + 0.3, spec.yr[1] - 0.3))];
    // Training days are spread out with jitter; new days fill gaps, including both edges.
    const train = Array.from({ length: spec.nTrain }, (_, i) =>
      point(x0 + span * (0.06 + 0.88 * (i + 0.15 + 0.7 * tools.rand()) / spec.nTrain)));
    const test = Array.from({ length: spec.nTest }, (_, i) => {
      const edge = i === 0 ? 0.02 + 0.04 * tools.rand() : i === 1 ? 0.92 + 0.05 * tools.rand() : tools.rand() * 0.9 + 0.05;
      return point(x0 + span * edge);
    });
    const fit = ols(train);
    return {
      kind: 'reg', key: spec.key, xr: spec.xr, yr: spec.yr, slopeStep: spec.slopeStep, icStep: spec.icStep,
      k: 0, m: Math.round(fit.my / spec.icStep), moves: 0, model: 'line', train, test,
      truth: { a: r3(a), b: r3(b) }, result: null,
    };
  }

  function makeCls(spec, tools, tier) {
    const th = uniform(tools, ...spec.angle) * Math.PI / 180;
    const n = [Math.cos(th), Math.sin(th)];
    const c = uniform(tools, -0.08, 0.08);
    const point = () => {
      const p = [r3(uniform(tools, 0.04, 0.96)), r3(uniform(tools, 0.04, 0.96))];
      let label = (p[0] - 0.5) * n[0] + (p[1] - 0.5) * n[1] - c > 0 ? 1 : 0;
      if (tools.rand() < tier.flip) label = 1 - label;
      return [p[0], p[1], label];
    };
    return {
      kind: 'cls', key: spec.key, x1r: spec.x1r, x2r: spec.x2r,
      a: 9, o: 0, moves: 0, model: 'line',
      train: Array.from({ length: spec.nTrain }, point),
      test: Array.from({ length: spec.nTest }, point),
      truth: { angle: r3(th * 180 / Math.PI), c: r3(c) }, result: null,
    };
  }

  function setupRun(S, tools, tierId) {
    const tier = config.tiers[tierId];
    Object.assign(S, {
      tier: tierId, target: tier.target, round: 0, phase: 'tune', total: 0, events: [], history: [],
      rounds: config.rounds.map((spec) => spec.kind === 'reg' ? makeReg(spec, tools, tier) : makeCls(spec, tools, tier)),
    });
  }

  // ---------- scores ----------
  const trainScore = (R) => R.kind === 'reg' ? mse(R, R.train) : accuracy(R, R.train);
  // Search heuristic only (never shown, never scored): how well the current model fits the
  // training days, 0-100. Classification uses a smooth margin so every turn or slide moves it.
  function fitPoints(R) {
    if (R.kind === 'reg') {
      const fit = ols(R.train);
      const best = mse(R, R.train, (x) => fit.a * x + fit.b), flat = mse(R, R.train, () => fit.my);
      return flat <= best ? 0 : 100 * clamp((flat - mse(R, R.train)) / (flat - best), 0, 1);
    }
    if (R.model !== 'line') return 100 * clamp((accuracy(R, R.train) - 0.5) / 0.4, 0, 1);
    const [nx, ny] = normalOf(R);
    const sign = rainSign(R);
    const soft = R.train.reduce((sum, p) => {
      const d = sign * ((p[0] - 0.5) * nx + (p[1] - 0.5) * ny - R.o * config.offsetStep);
      return sum + 1 / (1 + Math.exp(-12 * d * (p[2] ? 1 : -1)));
    }, 0) / R.train.length;
    return 100 * clamp((soft - 0.5) / 0.4, 0, 1);
  }

  function settle(R) {
    if (R.kind === 'reg') {
      const fit = ols(R.train);
      const best = mse(R, R.test, (x) => fit.a * x + fit.b);
      const flat = mse(R, R.test, () => fit.my);
      const mine = mse(R, R.test);
      const score = flat <= best ? (mine <= best ? 100 : 0)
        : Math.round(100 * clamp((flat - mine) / (flat - best), 0, 1));
      const fitTrain = mse(R, R.train, (x) => fit.a * x + fit.b);
      return { train: r3(mse(R, R.train)), test: r3(mine), best: r3(best), fitTrain: r3(fitTrain), score, model: R.model };
    }
    // Guessing (50%) earns nothing; 90% or better on new days earns the full 100.
    const test = accuracy(R, R.test);
    const score = Math.round(100 * clamp((test - 0.5) / 0.4, 0, 1));
    return { train: r3(accuracy(R, R.train)), test: r3(test), score, model: R.model };
  }

  // ---------- actions ----------
  const A = (id, group) => ({ id, group });
  const regMoves = [A('slope-up', 'adjust'), A('slope-down', 'adjust'), A('icept-up', 'adjust'), A('icept-down', 'adjust')];
  const clsMoves = [A('turn-left', 'adjust'), A('turn-right', 'adjust'), A('shift-out', 'adjust'), A('shift-in', 'adjust')];
  const toggle = A('toggle-model', 'model');
  const commit = A('commit', 'commit');
  const next = A('next', 'next');
  const wait = { id: 'wait', idle: true };

  // File the forecast: score it on the hidden new days and reveal them.
  function file(S, R, auto) {
    R.result = { ...settle(R), fit: r3(fitPoints(R)) };
    S.total += R.result.score;
    S.phase = 'reveal';
    S.history.push({ key: R.key, kind: R.kind, ...R.result });
    S.events = [...S.events, { kind: 'reveal', auto, ...R.result }];
  }
  const current = (S) => S.rounds[Math.min(S.round, S.rounds.length - 1)];
  const status = (S) => S.round < S.rounds.length ? 'playing' : S.total >= S.target ? 'won' : 'lost';

  function adjust(R, id) {
    if (id === 'slope-up') R.k = Math.min(R.k + 1, 40);
    if (id === 'slope-down') R.k = Math.max(R.k - 1, -40);
    if (id === 'icept-up') R.m = Math.min(R.m + 1, Math.round(R.yr[1] / R.icStep) + 10);
    if (id === 'icept-down') R.m = Math.max(R.m - 1, -Math.round(R.yr[1] / R.icStep) - 10);
    if (id === 'turn-left') R.a = (R.a + 1) % 36;
    if (id === 'turn-right') R.a = (R.a + 35) % 36;
    if (id === 'shift-out') R.o = Math.min(R.o + 1, config.offsetMax);
    if (id === 'shift-in') R.o = Math.max(R.o - 1, -config.offsetMax);
  }

  function observe(S) {
    const R = current(S);
    return {
      round: Math.min(S.round + 1, S.rounds.length), rounds: S.rounds.length, stage: R.kind === 'reg' ? 'regression' : 'classification',
      phase: S.phase, tier: S.tier, total: S.total, target: S.target, model: R.model,
      train: R.train.map((p) => p.slice()), trainScore: r3(trainScore(R)),
      slope: R.kind === 'reg' ? r3(R.k * R.slopeStep) : 0, intercept: R.kind === 'reg' ? r3(R.m * R.icStep) : 0,
      angle: R.kind === 'cls' ? R.a * config.angleStep : 0, offset: R.kind === 'cls' ? r3(R.o * config.offsetStep) : 0,
      // New days stay hidden until the forecast is filed.
      test: S.phase === 'reveal' ? R.test.map((p) => p.slice()) : [],
      testScore: S.phase === 'reveal' ? R.result.test : -1,
      roundScore: S.phase === 'reveal' ? R.result.score : -1,
    };
  }

  function rules() {
    return {
      config,
      meta: { predictReg, predictCls, lineAt, curveAt, lineSide, normalOf, rainSign, trainScore, mse, accuracy, ols, current },
      init(seed, tools) {
        const S = {};
        setupRun(S, tools, config.browserTier);
        return S;
      },
      actions(S) {
        const R = current(S);
        if (S.phase === 'reveal') return [next, wait];
        // Round 1 teaches the line alone: tilt first, then move it; the first forecast can be
        // filed after two adjustments, and the memorizer arrives in round 2.
        const first = S.round === 0;
        let moves = R.model === 'line' ? (R.kind === 'reg' ? regMoves : clsMoves) : [];
        // The very first choice is only the tilt; moving the line up or down unlocks after it.
        if (first && R.moves < 1) moves = moves.filter((m) => m.id.startsWith('slope'));
        return [...moves, ...(first ? [] : [toggle]), ...(first && R.moves < 2 ? [] : [commit]), wait];
      },
      apply(S, move) {
        const R = current(S);
        S.events = [];
        if (S.phase === 'reveal') {
          S.waits = move.id === 'wait' ? (S.waits || 0) + 1 : 0;
          if (move.id === 'next' || S.waits >= config.revealWaits) {
            S.waits = 0;
            S.round += 1;
            S.phase = 'tune';
            S.events = [{ kind: S.round >= S.rounds.length ? 'end' : 'round', round: S.round }];
          }
          return;
        }
        R.ticks = (R.ticks || 0) + 1;
        if (move.id === 'commit') return file(S, R, false);
        if (move.id !== 'wait') {
          const before = trainScore(R);
          if (move.id === 'toggle-model') R.model = R.model === 'line' ? 'curve' : 'line';
          else { adjust(R, move.id); R.moves = (R.moves || 0) + 1; }
          const after = trainScore(R);
          const better = R.kind === 'reg' ? after < before - 1e-9 : after > before + 1e-9;
          const worse = R.kind === 'reg' ? after > before + 1e-9 : after < before - 1e-9;
          S.events = [{ kind: 'adjust', id: move.id, better, worse, before: r3(before), after: r3(after) }];
        }
        if (R.ticks >= config.roundBudget) file(S, R, true);
      },
      status,
      // Search heuristic: training fit of every round so far (frozen when filed) plus a tiny
      // step for filing and moving on. Hidden new days never leak into it.
      progress(S) {
        // Earlier rounds weigh more (0.2^round) so a search finishes the round in hand
        // instead of rushing to the next one.
        let sum = 0, all = 0;
        S.rounds.forEach((R, i) => {
          const w = 0.2 ** i;
          all += w * 100.4;
          if (i < S.round) sum += w * (R.result.fit + 0.4);
          else if (i === S.round && S.phase === 'reveal') sum += w * (R.result.fit + 0.2);
          else sum += w * fitPoints(R); // current round live; later rounds at their untouched start
        });
        return clamp(sum / all, 0, 1);
      },
      phase(S) {
        if (S.round === 0 && S.turn < 2) return 'opening';
        return current(S).kind === 'reg' ? 'regression' : 'classification';
      },
      tags(S, move) {
        const R = current(S);
        if (move.id === 'toggle-model') return [R.model === 'line' ? 'K3:violate' : 'K3:follow'];
        if (move.id === 'commit') return [R.model === 'line' ? 'K3:follow' : 'K3:violate'];
        if (move.group !== 'adjust') return [];
        // K1: does the move lower training MSE? K2: does it move the boundary toward the
        // misplaced training days (smooth margin, so plateaus of equal accuracy still point a way)?
        const probe = clone(R);
        const before = fitPoints(probe);
        adjust(probe, move.id);
        const after = fitPoints(probe);
        const rule = R.kind === 'reg' ? 'K1' : 'K2';
        const better = after > before + 1e-9, worse = after < before - 1e-9;
        return better ? [rule + ':follow'] : worse ? [rule + ':violate'] : [];
      },
      env: {
        observe,
        reward(S) {
          const ev = S.events.find((e) => e.kind === 'reveal');
          if (!ev) return 0;
          // The last forecast settles the run, so its reward carries the win or loss.
          const last = S.round === S.rounds.length - 1;
          return ev.score / 100 + (last ? (S.total >= S.target ? 1 : -1) : 0);
        },
        task({ difficulty }) { return { tier: difficulty }; },
        setup(S, { spec }) {
          if (S.tier !== spec.tier) setupRun(S, taskTools(S), spec.tier);
        },
        verify(S) {
          const outcome = status(S);
          if (outcome === 'playing') return null;
          const reg = S.history.filter((h) => h.kind === 'reg'), cls = S.history.filter((h) => h.kind === 'cls');
          return { success: outcome === 'won', outcome, score: S.total,
            metrics: { rounds: S.history.length, regressionScore: reg.reduce((s, h) => s + h.score, 0),
              classificationScore: cls.reduce((s, h) => s + h.score, 0),
              memorized: S.history.filter((h) => h.model === 'curve').length } };
        },
        counterfactual(S) {
          // Hidden new days change; the public training days and legal actions stay the same.
          const hidden = clone(S);
          for (let i = hidden.round; i < hidden.rounds.length; i++) {
            const R = hidden.rounds[i];
            if (i === hidden.round && hidden.phase === 'reveal') continue;
            R.test = R.test.map((p) => R.kind === 'reg' ? [p[0], r3(p[1] + 1.5)] : [p[0], p[1], 1 - p[2]]);
          }
          hidden._rng = (S._rng ^ 311) >>> 0;
          return [hidden, { ...S, seed: (S.seed ^ 1) >>> 0 }];
        },
      },
    };
  }

  window.GAME_RULES = rules();
})();
