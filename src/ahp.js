// Метод аналізу ієрархій (AHP, Сааті) для визначення ваг субіндексів за оцінками експертів.
//
// Формат вхідного YAML:
//   criteria: [ORG, TECH, COLLAB]
//   experts:
//     expert_01:          # верхній трикутник матриці парних порівнянь за шкалою Сааті 1/9…9
//       ORG-TECH: 2       # ORG удвічі важливіший за TECH
//       ORG-COLLAB: 3
//       TECH-COLLAB: 1/2
import fs from 'node:fs';
import YAML from 'yaml';

// Індекс випадкової узгодженості (Saaty, 1980)
const RI = { 1: 0, 2: 0, 3: 0.58, 4: 0.9, 5: 1.12, 6: 1.24, 7: 1.32, 8: 1.41, 9: 1.45, 10: 1.49 };

const parseValue = v => {
  const s = String(v).trim();
  if (s.includes('/')) { const [a, b] = s.split('/').map(Number); return a / b; }
  return Number(s);
};

export function buildMatrix(criteria, pairs) {
  const n = criteria.length;
  const A = Array.from({ length: n }, () => new Array(n).fill(1));
  const idx = Object.fromEntries(criteria.map((c, k) => [c, k]));
  for (const [key, val] of Object.entries(pairs)) {
    const [a, b] = key.split('-');
    const v = parseValue(val);
    if (!(v > 0)) throw new Error(`Некоректне судження ${key}: ${val}`);
    A[idx[a]][idx[b]] = v;
    A[idx[b]][idx[a]] = 1 / v;
  }
  return A;
}

/** Ваги за головним власним вектором (степеневий метод), λmax та коефіцієнт узгодженості CR. */
export function weightsAndConsistency(A) {
  const n = A.length;
  let w = new Array(n).fill(1 / n);
  for (let it = 0; it < 1000; it++) {
    const next = A.map(row => row.reduce((s, a, j) => s + a * w[j], 0));
    const sum = next.reduce((s, x) => s + x, 0);
    const norm = next.map(x => x / sum);
    const diff = norm.reduce((s, x, k) => s + Math.abs(x - w[k]), 0);
    w = norm;
    if (diff < 1e-12) break;
  }
  const Aw = A.map(row => row.reduce((s, a, j) => s + a * w[j], 0));
  const lambda = Aw.reduce((s, x, k) => s + x / w[k], 0) / n;
  const ci = n > 2 ? (lambda - n) / (n - 1) : 0;
  const cr = RI[n] ? Math.max(ci / RI[n], 0) : 0;
  return { w, lambda, cr };
}

export function runAhp(file, crLimit = 0.1) {
  const spec = YAML.parse(fs.readFileSync(file, 'utf8'));
  const { criteria } = spec;
  const r4 = x => Math.round(x * 1e4) / 1e4;
  const experts = {}, accepted = [];
  for (const [name, pairs] of Object.entries(spec.experts)) {
    const A = buildMatrix(criteria, pairs);
    const { w, cr } = weightsAndConsistency(A);
    const ok = cr <= crLimit;
    experts[name] = { weights: Object.fromEntries(criteria.map((c, k) => [c, r4(w[k])])), CR: Math.round(cr * 1e3) / 1e3, accepted: ok };
    if (ok) accepted.push(A);
  }
  if (!accepted.length) throw new Error(`Жодна матриця не пройшла перевірку узгодженості (CR ≤ ${crLimit})`);
  // Агрегація індивідуальних суджень (AIJ): поелементне геометричне середнє матриць
  const n = criteria.length;
  const G = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) =>
    Math.exp(accepted.reduce((s, A) => s + Math.log(A[i][j]), 0) / accepted.length)));
  const { w, cr } = weightsAndConsistency(G);
  return {
    criteria,
    experts,
    n_accepted: accepted.length,
    group_weights: Object.fromEntries(criteria.map((c, k) => [c, r4(w[k])])),
    group_CR: Math.round(cr * 1e3) / 1e3,
  };
}
