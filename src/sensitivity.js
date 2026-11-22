// Аналіз невизначеності та чутливості (за OECD/JRC Handbook, 2008).
// Варіюються ваги субіндексів (розподіл Діріхле навколо базових ваг) і метод агрегації
// (геометричне / арифметичне середнє). Для кожної громади оцінюється інтервал рангу та
// ймовірність зміни рівня зрілості.
import { CAPACITY } from './config.js';
import { aggregate, assignLevel, normalize, quantile, rankDesc, round, spearman, subindexScores } from './model.js';

// Відтворюваний генератор випадкових чисел (mulberry32)
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rand) {
  const u = 1 - rand(), v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Гамма-розподіл (Marsaglia & Tsang)
function gamma(rand, shape) {
  if (shape < 1) return gamma(rand, shape + 1) * rand() ** (1 / shape);
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do { x = normal(rand); v = 1 + c * x; } while (v <= 0);
    v = v ** 3;
    const u = rand();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function dirichlet(rand, alpha) {
  const g = alpha.map(a => gamma(rand, a));
  const s = g.reduce((x, y) => x + y, 0);
  return g.map(x => x / s);
}

export function runSensitivity(cfg, rows, { n = 1000, concentration = 20, seed = 42 } = {}) {
  const rand = rng(seed);
  const m = cfg.model;
  const baseW0 = CAPACITY.map(s => m.subindex_weights[s]);
  const baseW = baseW0.map(x => x / baseW0.reduce((a, b) => a + b, 0));
  const minCov = m.min_coverage ?? 0.6;
  const subs = subindexScores(cfg, normalize(cfg, rows));
  const keep = subs.map((s, k) => [s, k]).filter(([s]) => CAPACITY.every(c => s.coverage[c] >= minCov));
  if (keep.length < 3) throw new Error('Для аналізу чутливості потрібно щонайменше 3 громади з повними даними');
  const scores = keep.map(([s]) => s.scores);
  const ids = keep.map(([, k]) => rows[k].katottg);
  const weakest = scores.map(s => Math.min(...CAPACITY.map(c => s[c])));
  const wObj = w => Object.fromEntries(CAPACITY.map((c, k) => [c, w[k]]));

  const base = scores.map(s => aggregate(s, wObj(baseW), m.aggregation ?? 'geometric'));
  const baseRank = rankDesc(base);
  const baseLevel = base.map((x, k) => assignLevel(x, weakest[k], m.levels)[0]);

  const ranks = [], rhos = [], changes = new Array(scores.length).fill(0);
  for (let it = 0; it < n; it++) {
    const w = dirichlet(rand, baseW.map(x => x * concentration));
    const method = rand() < 0.5 ? 'geometric' : 'arithmetic';
    const idm = scores.map(s => aggregate(s, wObj(w), method));
    ranks.push(rankDesc(idm));
    idm.forEach((x, k) => { if (assignLevel(x, weakest[k], m.levels)[0] !== baseLevel[k]) changes[k]++; });
    rhos.push(spearman(base, idm));
  }
  const table = ids.map((id, k) => {
    const rk = ranks.map(r => r[k]);
    return {
      katottg: id,
      IDM_base: round(base[k]),
      rank_base: baseRank[k],
      rank_median: quantile(rk, 0.5),
      rank_p05: quantile(rk, 0.05),
      rank_p95: quantile(rk, 0.95),
      p_level_change: round(changes[k] / n, 3),
    };
  });
  const shifts = ranks.flatMap(r => r.map((x, k) => Math.abs(x - baseRank[k])));
  const summary = {
    runs: n,
    hromadas: ids.length,
    mean_spearman_vs_base: round(rhos.reduce((a, b) => a + b, 0) / n),
    min_spearman_vs_base: round(Math.min(...rhos)),
    mean_abs_rank_shift: round(shifts.reduce((a, b) => a + b, 0) / shifts.length, 3),
    share_level_change_any: round(changes.filter(c => c > 0).length / ids.length, 3),
  };
  return { table, summary };
}

/**
 * Чутливість рангу скринінгового індексу IDM-OD: ваги OD-показників варіюються за розподілом Діріхле
 * навколо рівних ваг, агрегація — арифметичне або геометричне середнє (з нижньою межею 0,01).
 * Відсутні показники пропускаються з перерозподілом ваги, як і в базовому розрахунку.
 * norms — масив об'єктів { code: нормоване значення 0–1 | NaN | null }; повертає інтервал рангу для кожної громади.
 */
export function screeningSensitivity(codes, norms, { n = 500, concentration = 20, seed = 42, floor = 0.01 } = {}) {
  const rand = rng(seed);
  const vals = norms.map(z => codes.map(c => (Number.isFinite(z?.[c]) ? z[c] : NaN)));
  const has = vals.map(v => v.some(Number.isFinite));
  const index = (w, method) => vals.map((v, k) => {
    if (!has[k]) return NaN;
    let s = 0, ws = 0;
    v.forEach((x, j) => {
      if (!Number.isFinite(x)) return;
      ws += w[j];
      s += method === 'geometric' ? w[j] * Math.log(Math.max(x, floor)) : w[j] * x;
    });
    return method === 'geometric' ? Math.exp(s / ws) : s / ws;
  });
  const eq = codes.map(() => 1 / codes.length);
  const base = index(eq, 'arithmetic');
  const ranked = (xs) => { // швидке ранжування для великої кількості громад: однакові значення — однаковий ранг
    const idx = xs.map((x, k) => [x, k]).filter(([x]) => Number.isFinite(x)).sort((a, b) => b[0] - a[0]);
    const r = new Array(xs.length).fill(NaN);
    idx.forEach(([x, k], i) => { r[k] = i > 0 && idx[i - 1][0] === x ? r[idx[i - 1][1]] : i + 1; });
    return r;
  };
  const baseRank = ranked(base);
  const ranks = vals.map(() => []);
  const rhos = [];
  for (let it = 0; it < n; it++) {
    const w = dirichlet(rand, eq.map(x => x * concentration * codes.length));
    const idm = index(w, rand() < 0.5 ? 'geometric' : 'arithmetic');
    ranked(idm).forEach((r, k) => { if (Number.isFinite(r)) ranks[k].push(r); });
    if (it % 10 === 0) rhos.push(spearman(base, idm));
  }
  const total = has.filter(Boolean).length;
  const table = vals.map((_, k) => {
    if (!has[k]) return null;
    const rk = ranks[k];
    const p05 = Math.round(quantile(rk, 0.05)), p95 = Math.round(quantile(rk, 0.95));
    const width = (p95 - p05) / total;
    return {
      rank_base: baseRank[k], rank_median: Math.round(quantile(rk, 0.5)), rank_p05: p05, rank_p95: p95,
      width: round(width, 4), stability: width <= 0.05 ? 'стабільний' : width <= 0.15 ? 'помірно стабільний' : 'нестабільний',
    };
  });
  const widths = table.filter(Boolean).map(t => t.width);
  return {
    table,
    summary: {
      runs: n, hromadas: total, concentration,
      mean_spearman_vs_base: round(rhos.reduce((a, b) => a + b, 0) / rhos.length),
      min_spearman_vs_base: round(Math.min(...rhos)),
      median_width: round(quantile(widths, 0.5), 4),
      stable: table.filter(t => t?.stability === 'стабільний').length,
      moderate: table.filter(t => t?.stability === 'помірно стабільний').length,
      unstable: table.filter(t => t?.stability === 'нестабільний').length,
    },
  };
}
