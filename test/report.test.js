// Тести звіту про цифрову зрілість громади. Мережа не використовується.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { writeCsv } from '../src/csv.js';
import { fmtValue, reportData, reportHtml } from '../src/hromadaReport.js';
import { Dataset } from '../src/platform.js';
import { startServer } from '../src/server.js';

const CFG = loadConfig();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idm-rep-'));
function fixture() {
  const dir = tmp();
  const cw = Array.from({ length: 8 }, (_, k) => ({
    katottg: `UA0${k}`, hromada: `Громада${k} сільська`, oblast: k < 6 ? 'Волинська' : 'Сумська', X_TYPE: 'сільська', X_POP: 3000 + k, X_WAR: k === 7 ? 3 : 0,
  }));
  const od = cw.map((r, k) => ({
    katottg: r.katottg, C1: k % 3, C6: k > 4 ? 1 : 0, O3: k * 1.5, C4: 10 + 10 * k, datagov_match: k === 1 ? 'none' : 'auto',
    prozorro_match: 'auto', prozorro_n: 5 + k * 10, prozorro_n_index: 100, prozorro_coverage: 0.3,
  }));
  writeCsv(path.join(dir, 'crosswalk.csv'), cw);
  writeCsv(path.join(dir, 'open_data.csv'), od);
  return dir;
}

test('reportData: підсумок, показники, 3–5 кроків, лідери за слабкими показниками, обмеження', async () => {
  const st = await new Dataset('real', 'r', fixture()).load(CFG);
  const d = reportData(CFG, st, 'UA01', { now: new Date('2026-10-20T12:00:00Z') });
  assert.equal(d.title, 'Звіт про цифрову зрілість громади');
  assert.equal(d.hromada.name, 'Громада1 сільська');
  assert.equal(d.indicators.length, 6);
  assert.ok(d.steps.length >= 3 && d.steps.length <= 5, String(d.steps.length));
  for (const s of d.steps) assert.ok(s.what && s.why && s.indicator);
  assert.ok(d.weak.length >= 1);
  assert.ok(d.leaders.length >= 1 && d.leaders.every(l => l.katottg !== 'UA01'));
  assert.ok(d.leaders.some(l => l.reason.includes('найкращі серед схожих')));
  assert.ok(d.limits.some(l => l.includes('Prozorro попередні')));
  assert.ok(d.limits.some(l => l.includes('data.gov.ua')), 'рада не знайдена на data.gov.ua');
  assert.ok(d.limits.some(l => l.includes('Мала вибірка')));
  assert.equal(d.summary.peer_group.scope, 'oblast');
  assert.ok(d.summary.verdict.length > 20);
  const occ = reportData(CFG, st, 'UA07');
  assert.ok(occ.limits.some(l => l.includes('окупована')));
  assert.throws(() => reportData(CFG, st, 'UA99'), /не знайдено/);
});

test('reportHtml: усі розділи, друковані сторінки; узгодження одиниць', async () => {
  const st = await new Dataset('real', 'r', fixture()).load(CFG);
  const html = reportHtml(reportData(CFG, st, 'UA03'));
  for (const s of ['Підсумок', 'Показники: сильні та слабкі сторони', 'Що зробити', 'У кого вчитися', 'Дані та метод коротко', 'window.print()', '@page'])
    assert.ok(html.includes(s), s);
  assert.equal((html.match(/<section class="page/g) || []).length, 4);
  assert.ok(!html.includes('Нотатки зустрічі'));
  const c1 = CFG.indicators.find(i => i.code === 'C1');
  assert.deepEqual([1, 2, 5, 11, 21].map(n => fmtValue(c1, n)), ['1 набір', '2 набори', '5 наборів', '11 наборів', '21 набір']);
});

test('API: /report/<КАТОТТГ> повертає HTML звіту, невідома громада — 404', async () => {
  const server = await startServer({ port: 0, dataDir: fixture() });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = await fetch(`${base}/report/UA02`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(await r.text(), /Громада2 сільська/);
    assert.equal((await fetch(`${base}/report/UA99`)).status, 404);
    assert.equal((await fetch(`${base}/report/..%2Fx`)).status, 400);
  } finally {
    server.close();
  }
});
