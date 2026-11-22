// Ядро розрахунку IDM_TG: нормалізація, агрегація, рівні зрілості, типологія.
// Дані — масив записів { katottg, hromada, O1: …, O2: … }; відсутнє значення — NaN.
import { CAPACITY } from './config.js';
import { num } from './csv.js';

export const round = (x, d = 4) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : NaN);
const transform = (x, how) => (how === 'log1p' ? Math.log1p(x) : x);

// Квантиль з лінійною інтерполяцією (як у pandas / numpy за замовчуванням)
export function quantile(values, q) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const pos = (v.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

/**
 * Числові межі [min, max] для кожного індикатора. Межа "p90" калібрується за 90-м перцентилем
 * розподілу (після трансформації) серед громад, для яких індикатор відомий.
 */
export function resolveGoalposts(cfg, rows) {
  const out = {};
  for (const ind of cfg.indicators) {
    let [lo, hi] = ind.goalposts;
    if (typeof hi === 'string' && hi.toLowerCase() === 'p90') {
      const col = rows.map(r => num(r[ind.code])).filter(Number.isFinite).map(x => transform(x, ind.transform));
      hi = quantile(col, 0.9);
      if (!Number.isFinite(hi) || hi <= lo) {
        const mx = col.length ? Math.max(...col) : NaN;
        hi = Number.isFinite(mx) && mx > lo ? mx : lo + 1;
      }
    } else hi = transform(Number(hi), ind.transform);
    out[ind.code] = [transform(Number(lo), ind.transform), hi];
  }
  return out;
}

/** Нормалізація «відстань до цілі»: (x − min)/(max − min), обрізана до [0, 1]; інверсія для direction = −1. */
export function normalize(cfg, rows, goalposts) {
  const gp = goalposts ?? resolveGoalposts(cfg, rows);
  return rows.map(r => {
    const z = {};
    for (const ind of cfg.indicators) {
      const x = num(r[ind.code]);
      if (!Number.isFinite(x)) { z[ind.code] = NaN; continue; }
      const [lo, hi] = gp[ind.code];
      const v = Math.min(1, Math.max(0, (transform(x, ind.transform) - lo) / (hi - lo)));
      z[ind.code] = ind.direction === -1 ? 1 - v : v;
    }
    return z;
  });
}

/** Середнє зважене наявних індикаторів у субіндексі та покриття (частка ваги з даними). */
export function subindexScores(cfg, norm) {
  return norm.map(z => {
    const scores = {}, coverage = {};
    for (const sub of Object.keys(cfg.subindices)) {
      const inds = cfg.bySubindex(sub);
      const total = inds.reduce((s, i) => s + i.weight, 0);
      let wsum = 0, acc = 0;
      for (const i of inds) if (Number.isFinite(z[i.code])) { wsum += i.weight; acc += i.weight * z[i.code]; }
      scores[sub] = wsum > 0 ? acc / wsum : NaN;
      coverage[sub] = wsum / total;
    }
    return { scores, coverage };
  });
}

/** Агрегує субіндекси спроможності в IDM: зважене геометричне або арифметичне середнє. */
export function aggregate(scores, weights, method = 'geometric', floor = 0.01) {
  const subs = Object.keys(weights);
  const wsum = subs.reduce((s, k) => s + weights[k], 0);
  if (subs.some(k => !Number.isFinite(scores[k]))) return NaN;
  if (method === 'geometric') {
    return Math.exp(subs.reduce((s, k) => s + (weights[k] / wsum) * Math.log(Math.max(scores[k], floor)), 0));
  }
  return subs.reduce((s, k) => s + (weights[k] / wsum) * scores[k], 0);
}

/** Найвищий рівень, для якого виконуються і межа індексу, і порогове правило для найслабшого субіндексу. */
export function assignLevel(idm, weakest, levels) {
  let best = [levels[0].level, levels[0].name];
  for (const lv of levels) if (idm >= lv.min_index && weakest >= lv.min_subindex) best = [lv.level, lv.name];
  return best;
}

export function typology(idm, iro, t) {
  if (!Number.isFinite(idm) || !Number.isFinite(iro)) return 'н/д';
  if (idm >= t && iro >= t) return 'A: зріла і стійка';
  if (idm >= t) return 'B: потенціал не конвертовано в результати';
  if (iro >= t) return 'C: стійкість за рахунок неформальних ресурсів';
  return 'D: вразлива';
}

/** Повний розрахунок: субіндекси, IDM, IRO, рівень зрілості, типологія, покриття даними. */
export function compute(cfg, rows, { weights, method, goalposts } = {}) {
  const m = cfg.model;
  weights = weights ?? m.subindex_weights;
  method = method ?? m.aggregation ?? 'geometric';
  const minCov = m.min_coverage ?? 0.6;
  const subs = subindexScores(cfg, normalize(cfg, rows, goalposts));
  return rows.map((r, k) => {
    const { scores, coverage } = subs[k];
    const res = { katottg: r.katottg };
    for (const sub of Object.keys(cfg.subindices)) {
      res[`S_${sub}`] = round(scores[sub]);
      res[`cov_${sub}`] = round(coverage[sub], 2);
    }
    const idm = aggregate(scores, weights, method, m.geometric_floor ?? 0.01);
    res.IDM = round(idm);
    res.IRO = round(scores.RES ?? NaN);
    const complete = CAPACITY.every(s => coverage[s] >= minCov);
    const capScores = CAPACITY.map(s => scores[s]);
    const weakestVal = Math.min(...capScores.map(x => (Number.isFinite(x) ? x : Infinity)));
    const [level, levelName] = complete && Number.isFinite(idm)
      ? assignLevel(idm, weakestVal, m.levels) : [NaN, 'недостатньо даних'];
    res.level = level;
    res.level_name = levelName;
    res.weakest_subindex = Number.isFinite(weakestVal) ? CAPACITY[capScores.indexOf(weakestVal)] : '';
    res.typology = complete && (coverage.RES ?? 0) >= minCov
      ? typology(idm, scores.RES, m.typology_threshold ?? 0.5) : 'н/д';
    return res;
  });
}

/** Ранги за спаданням (method="min"), NaN лишається NaN. */
export function rankDesc(values) {
  return values.map(v => (Number.isFinite(v) ? 1 + values.filter(o => Number.isFinite(o) && o > v).length : NaN));
}

/**
 * Стартовий скринінговий індекс IDM-OD: лише індикатори з відкритих даних, рівні ваги.
 * Рахується для всіх громад без їхньої участі й показує «видиму ззовні» частину зрілості.
 */
export function computeOpenDataScreening(cfg, rows, goalposts, codes) {
  const od = codes ?? cfg.codes('OD');
  const norm = normalize(cfg, rows, goalposts);
  const out = norm.map((z, k) => {
    const rec = { katottg: rows[k].katottg };
    const vals = od.map(c => z[c]);
    od.forEach(c => { rec[`n_${c}`] = round(z[c]); });
    const known = vals.filter(Number.isFinite);
    rec.od_coverage = round(known.length / od.length, 2);
    // правило покриття: індекс рахується, лише коли є щонайменше od_min_coverage показників
    const minCov = codes ? 0 : cfg.model?.od_min_coverage ?? 0;
    rec.IDM_OD = known.length && known.length / od.length >= minCov - 1e-9 ? round(known.reduce((a, b) => a + b, 0) / known.length) : NaN;
    rec.od_insufficient = known.length > 0 && !Number.isFinite(rec.IDM_OD);
    return rec;
  });
  const ranks = rankDesc(out.map(r => r.IDM_OD));
  out.forEach((r, k) => { r.rank_OD = ranks[k]; });
  return out;
}

/** Рангова кореляція Спірмена (середні ранги для однакових значень), лише для пар без пропусків. */
export function spearman(a, b) {
  const pairs = a.map((x, k) => [x, b[k]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  const avgRanks = vals => {
    const idx = vals.map((v, k) => [v, k]).sort((p, q) => p[0] - q[0]);
    const r = new Array(vals.length);
    for (let i = 0; i < idx.length;) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      for (let t = i; t <= j; t++) r[idx[t][1]] = (i + j) / 2 + 1;
      i = j + 1;
    }
    return r;
  };
  const rx = avgRanks(pairs.map(p => p[0])), ry = avgRanks(pairs.map(p => p[1]));
  const mean = v => v.reduce((s, x) => s + x, 0) / v.length;
  const mx = mean(rx), my = mean(ry);
  let sxy = 0, sxx = 0, syy = 0;
  for (let k = 0; k < rx.length; k++) {
    sxy += (rx[k] - mx) * (ry[k] - my); sxx += (rx[k] - mx) ** 2; syy += (ry[k] - my) ** 2;
  }
  return sxy / Math.sqrt(sxx * syy);
}
