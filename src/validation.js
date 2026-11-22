// Перевірка валідності скринінгового індексу: зв'язок із контекстом громади та просторова автокореляція.
import { rng } from './sensitivity.js';
import { quantile, round, spearman } from './model.js';

const isNum = v => typeof v === 'number' && Number.isFinite(v);

/** Розмірні групи громад за населенням (оцінка Держстату). */
export const SIZE_BANDS = [
  { id: 'xs', label: 'до 5 тис.', max: 5000 },
  { id: 's', label: '5–10 тис.', max: 10000 },
  { id: 'm', label: '10–20 тис.', max: 20000 },
  { id: 'l', label: '20–50 тис.', max: 50000 },
  { id: 'xl', label: '50–100 тис.', max: 100000 },
  { id: 'xxl', label: 'понад 100 тис.', max: Infinity },
];
export const sizeBand = pop => (isNum(pop) && pop > 0 ? SIZE_BANDS.find(b => pop < b.max) : null);

/**
 * Глобальний індекс Морана I з рядково-нормованими вагами сусідства і перестановочним тестом.
 * values — { КАТОТТГ: значення }, nb — { КАТОТТГ: [сусіди] }. Враховуються лише громади зі значенням.
 */
export function moransI(values, nb, { permutations = 999, seed = 42 } = {}) {
  const ids = Object.keys(values).filter(k => isNum(values[k]) && nb[k]);
  const idx = new Map(ids.map((k, i) => [k, i]));
  const adj = ids.map(k => nb[k].map(j => idx.get(j)).filter(j => j !== undefined));
  const n = ids.length;
  const stat = x => {
    const mean = x.reduce((a, b) => a + b, 0) / n;
    const z = x.map(v => v - mean);
    const den = z.reduce((a, v) => a + v * v, 0);
    let num = 0, s0 = 0;
    adj.forEach((nbs, i) => { if (!nbs.length) return; const w = 1 / nbs.length; for (const j of nbs) num += w * z[i] * z[j]; s0 += 1; });
    return s0 && den ? (n / s0) * (num / den) : NaN;
  };
  const x = ids.map(k => values[k]);
  const I = stat(x);
  const rand = rng(seed);
  let ge = 0;
  const perm = x.slice();
  for (let p = 0; p < permutations; p++) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
    if (stat(perm) >= I) ge++;
  }
  return { I: round(I, 4), expected: round(-1 / (n - 1), 4), p_value: round((ge + 1) / (permutations + 1), 4), n, permutations, with_neighbours: adj.filter(a => a.length).length };
}

/** Зведення валідації для сторінки «Методика». */
export function validation(records, nb) {
  const rows = records.filter(r => isNum(r.IDM_OD));
  const rho = (get) => {
    const pairs = rows.map(r => [r.IDM_OD, get(r)]).filter(([, v]) => isNum(v));
    return pairs.length >= 10 ? { rho: round(spearman(pairs.map(p => p[0]), pairs.map(p => p[1])), 3), n: pairs.length } : null;
  };
  const byBand = SIZE_BANDS.map(b => {
    const g = rows.filter(r => sizeBand(r.context.X_POP)?.id === b.id).map(r => r.IDM_OD);
    return { id: b.id, label: b.label, n: g.length, median: g.length ? round(quantile(g, 0.5), 3) : null };
  });
  return {
    spearman: { X_POP: rho(r => r.context.X_POP), X_REV_PC: rho(r => r.context.X_REV_PC), X_MDT: rho(r => r.context.X_MDT) },
    by_size: byBand,
    moran: nb ? moransI(Object.fromEntries(rows.map(r => [r.katottg, r.IDM_OD])), nb) : null,
  };
}
