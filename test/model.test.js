// Тести на синтетичних (умовних) даних. Жодні значення тут не є реальними даними громад.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { buildMatrix, runAhp, weightsAndConsistency } from '../src/ahp.js';
import { loadConfig } from '../src/config.js';
import { aggregate, assignLevel, compute, computeOpenDataScreening, normalize, quantile, resolveGoalposts, spearman } from '../src/model.js';
import { readFilled, writeTemplate } from '../src/selfassessment.js';
import { rng, runSensitivity } from '../src/sensitivity.js';

const CFG = loadConfig();
const close = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idm-'));

test('24 індикатори, 5 у скринінговому індексі, O6 — контекст', () => {
  assert.equal(CFG.indicators.length, 24);
  assert.deepEqual(new Set(CFG.codes('OD')), new Set(['O3', 'T6', 'C1', 'C4', 'C6']));
  assert.equal(CFG.indicators.find(i => i.code === 'O6').index, false);
});

test('нормалізація: межі та зворотний напрям', () => {
  const rows = [0, 1, 3, 10].map((r3, k) => ({ R3: r3, O4: [-5, 50, 100, 150][k] }));
  const n = normalize(CFG, rows);
  n.map(z => z.R3).forEach((v, k) => close(v, [1, 2 / 3, 0, 0][k]));
  n.map(z => z.O4).forEach((v, k) => close(v, [0, 0.5, 1, 1][k]));
});

test('межа p90 і логарифмічна шкала', () => {
  const rows = Array.from({ length: 101 }, (_, k) => ({ C1: k }));
  const [lo, hi] = resolveGoalposts(CFG, rows).C1;
  assert.equal(lo, 0);
  close(hi, quantile(rows.map(r => Math.log1p(r.C1)), 0.9), 1e-12);
});

test('геометрична агрегація штрафує дисбаланс (умовний приклад зі статті)', () => {
  const w = { ORG: 1 / 3, TECH: 1 / 3, COLLAB: 1 / 3 };
  const B = { ORG: 0.8, TECH: 0.75, COLLAB: 0.2 }, C = { ORG: 0.6, TECH: 0.55, COLLAB: 0.58 };
  const gB = aggregate(B, w, 'geometric'), gC = aggregate(C, w, 'geometric');
  assert.ok(aggregate(B, w, 'arithmetic') > aggregate(C, w, 'arithmetic') && gC > gB);
  close(gB, 0.493); close(gC, 0.576);
  const L = CFG.model.levels;
  assert.equal(assignLevel(gB, 0.2, L)[1], 'Базовий');
  assert.equal(assignLevel(gC, 0.55, L)[1], 'Спроможний');
  assert.equal(assignLevel(aggregate(B, w, 'arithmetic'), 0.2, L)[1], 'Базовий'); // порогове правило
});

export function fullRecord(level, katottg) {
  const rec = { katottg };
  for (const ind of CFG.indicators) {
    const [lo, hiRaw] = ind.goalposts;
    const hi = typeof hiRaw === 'string' ? 10 : hiRaw;
    const v = lo + level * (hi - lo);
    rec[ind.code] = ind.direction === -1 ? hi - v : v;
  }
  return rec;
}

test('повний розрахунок і нестача даних', () => {
  const res = compute(CFG, [fullRecord(0.9, 'hi'), fullRecord(0.3, 'lo'), { katottg: 'sparse', O1: 2 }]);
  assert.equal(res[0].level, 4);
  assert.ok(res[0].typology.startsWith('A'));
  assert.ok(res[1].typology.startsWith('D'));
  assert.equal(res[2].level_name, 'недостатньо даних');
});

test('скринінговий індекс', () => {
  const rows = [
    { katottg: 'a', O3: 0.1, C6: 0, C1: 0, C4: 40 },
    { katottg: 'b', O3: 1.0, C6: 1, C1: 30, C4: 90 },
    { katottg: 'c', O3: '', C6: 1, C1: 5, C4: 70 },
  ];
  const s = computeOpenDataScreening(CFG, rows);
  assert.equal(s.find(r => r.rank_OD === 1).katottg, 'b');
  assert.equal(s[2].od_coverage, 0.6); // 3 з 5 показників індексу (без O3, T6)
  assert.ok(Number.isFinite(s[2].IDM_OD));
  // правило покриття: менше половини показників — індекс не рахується
  const few = computeOpenDataScreening(CFG, [...rows, { katottg: 'd', C1: 3, C6: 1 }]);
  assert.ok(Number.isNaN(few[3].IDM_OD));
  assert.equal(few[3].od_insufficient, true);
  // попередня 4-показникова версія — для порівняння
  assert.equal(computeOpenDataScreening(CFG, rows, undefined, ['C1', 'C6', 'O3', 'C4'])[2].od_coverage, 0.75);
});

test('AHP: повністю узгоджена матриця', () => {
  const { w, cr } = weightsAndConsistency(buildMatrix(['ORG', 'TECH', 'COLLAB'], { 'ORG-TECH': 2, 'ORG-COLLAB': 4, 'TECH-COLLAB': 2 }));
  [4 / 7, 2 / 7, 1 / 7].forEach((x, k) => close(w[k], x, 1e-9));
  close(cr, 0, 1e-9);
});

test('AHP: групові ваги, неузгоджена матриця відхиляється', () => {
  const f = path.join(tmp(), 'experts.yaml');
  fs.writeFileSync(f, `criteria: [ORG, TECH, COLLAB]
experts:
  e1: {ORG-TECH: 1, ORG-COLLAB: 2, TECH-COLLAB: 2}
  e2: {ORG-TECH: 1/2, ORG-COLLAB: 1, TECH-COLLAB: 3}
  bad: {ORG-TECH: 9, ORG-COLLAB: 1/9, TECH-COLLAB: 9}
`);
  const r = runAhp(f);
  assert.equal(r.n_accepted, 2);
  assert.equal(r.experts.bad.accepted, false);
  close(Object.values(r.group_weights).reduce((a, b) => a + b, 0), 1);
});

test('анкета: створення, заповнення, зчитування', async () => {
  const f = path.join(tmp(), 'a.xlsx');
  await writeTemplate(CFG, f, 'UA00000000000000000', 'Умовна громада');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(f);
  const ws = wb.getWorksheet('Анкета');
  let start = 0;
  ws.eachRow((row, n) => { if (!start && row.getCell(1).value === 'Код') start = n + 1; });
  for (let r = start; r <= ws.rowCount; r++) ws.getRow(r).getCell(7).value = 1;
  await wb.xlsx.writeFile(f);
  const [rec] = await readFilled([f]);
  assert.equal(rec.katottg, 'UA00000000000000000');
  assert.equal(rec.O1, 1);
  assert.ok(!('O3' in rec)); // OD-індикатори не входять до анкети
});

test('аналіз чутливості', () => {
  const rand = rng(0);
  const rows = Array.from({ length: 12 }, (_, k) => fullRecord(0.1 + 0.8 * rand(), `h${k}`));
  const { table, summary } = runSensitivity(CFG, rows, { n: 200 });
  assert.equal(summary.hromadas, 12);
  assert.ok(summary.mean_spearman_vs_base > 0.5 && summary.mean_spearman_vs_base <= 1);
  assert.ok(table.every(r => r.rank_p05 <= r.rank_p95));
});

test('Спірмен з однаковими значеннями', () => {
  close(spearman([1, 2, 2, 3], [10, 20, 20, 30]), 1, 1e-12);
  close(spearman([1, 2, 3], [3, 2, 1]), -1, 1e-12);
});
