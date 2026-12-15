// Тести експорту, зведення якості даних і знімка. Мережа не використовується.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { CONFIG_DIR, loadConfig } from '../src/config.js';
import { csvText, parseCsv, writeCsv } from '../src/csv.js';
import { codebook, makeSnapshot, qualitySummary, screeningTable, xlsxBuffer } from '../src/export.js';
import { screeningSensitivity } from '../src/sensitivity.js';
import { buildRecords, Dataset } from '../src/platform.js';
import { startServer } from '../src/server.js';

const CFG = loadConfig();
const m_sens = dir => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).sensitivity;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idm-ex-'));
const CW = [
  { katottg: 'UA01', hromada: 'Перша міська', oblast: 'Сумська', budget_code: '1' },
  { katottg: 'UA02', hromada: 'Друга сільська', oblast: 'Сумська' },
  { katottg: 'UA03', hromada: 'Третя селищна', oblast: 'Львівська' },
  { katottg: 'UA04', hromada: 'Четверта сільська', oblast: 'Львівська' }];
const OD = [
  { katottg: 'UA01', C1: 5, C6: 1, O3: 2, C4: 60, datagov_match: 'auto', prozorro_match: 'auto', prozorro_n: 80, prozorro_n_index: 900, prozorro_coverage: 0.2 },
  { katottg: 'UA02', C1: 0, C6: 0, O3: 100, C4: 0, datagov_match: 'none', prozorro_match: 'auto', prozorro_n: 2, prozorro_n_index: 600, prozorro_coverage: 0.1 },
  { katottg: 'UA03', datagov_match: 'ambiguous', prozorro_match: 'none' },
  { katottg: 'UA04', C1: 1, C6: 0, datagov_match: 'auto', prozorro_match: 'auto', prozorro_n_index: 3, prozorro_coverage: 0 }];

test('qualitySummary: зіставлення, покриття, пропуски й аномалії', () => {
  const { records } = buildRecords(CFG, { crosswalk: CW, openData: OD });
  const q = qualitySummary(CFG, records);
  assert.equal(q.total, 4);
  assert.deepEqual(q.datagov.counts, { auto: 2, none: 1, ambiguous: 1 });
  assert.deepEqual(q.datagov.none.map(h => h.katottg), ['UA02']);
  assert.deepEqual(q.prozorro.none.map(h => h.katottg), ['UA03']);
  assert.deepEqual(q.prozorro.no_tenders.map(h => h.katottg), ['UA04']); // зіставлено, але O3 немає
  assert.equal(q.prozorro.provisional, true);
  assert.equal(q.prozorro.coverage.n, 3);
  assert.equal(q.prozorro.coverage.ge20, 1);
  assert.equal(q.missing.find(m => m.key === 'X_POP').missing, 4);
  assert.equal(q.missing.find(m => m.key === 'budget_code').missing, 3);
  assert.equal(q.missing.find(m => m.key === 'C1').missing, 1);
  assert.deepEqual(q.anomalies.o3_high.map(h => [h.katottg, h.small_sample]), [['UA02', true]]);
  assert.deepEqual(q.anomalies.c4_zero.map(h => h.katottg), ['UA02']);
});

test('CSV з BOM і XLSX: кирилиця, коми, порожні значення', async () => {
  const text = csvText(['Назва', 'Значення, %'], [['Громада, «А»', 1.5], ['Б', null]]);
  assert.ok(text.startsWith('﻿'));
  const back = parseCsv(text);
  assert.deepEqual(back, [{ 'Назва': 'Громада, «А»', 'Значення, %': '1.5' }, { 'Назва': 'Б', 'Значення, %': '' }]);
  const buf = await xlsxBuffer([{ name: 'Громади', header: ['Назва', 'Індекс'], rows: [['Перша', 0.5], ['Друга', NaN]] }]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.getWorksheet('Громади');
  assert.equal(ws.getRow(1).getCell(1).value, 'Назва');
  assert.equal(ws.getRow(2).getCell(2).value, 0.5);
  assert.equal(ws.getRow(3).getCell(2).value, null);
});

test('makeSnapshot: папка з копіями входів, скринінгом і маніфестом із SHA-256', async () => {
  const dir = tmp();
  writeCsv(path.join(dir, 'crosswalk.csv'), CW);
  writeCsv(path.join(dir, 'open_data.csv'), OD);
  const ds = new Dataset('real', 'Реальні дані', dir);
  const state = await ds.load(CFG);
  const snap = await makeSnapshot({ cfg: CFG, state, dataDir: dir, version: '9.9.9', configDir: CONFIG_DIR, now: new Date('2026-01-02T03:04:05Z') });
  assert.equal(snap.id, '2026-01-02T03-04-05Z');
  const files = fs.readdirSync(snap.dir).sort();
  for (const f of ['crosswalk.csv', 'open_data.csv', 'screening.csv', 'codebook.csv', 'manifest.json', 'indicators.yaml', 'model.yaml']) assert.ok(files.includes(f), f);
  assert.equal(m_sens(snap.dir).hromadas, 2); // UA03 без OD-даних, UA04 — лише 2 з 5 показників
  const m = JSON.parse(fs.readFileSync(path.join(snap.dir, 'manifest.json'), 'utf8'));
  assert.equal(m.version, '9.9.9');
  assert.equal(m.hromadas, 4);
  assert.equal(m.prozorro.provisional, true);
  assert.match(m.inputs.find(i => i.file === 'open_data.csv').sha256, /^[0-9a-f]{64}$/);
  const scr = parseCsv(fs.readFileSync(path.join(snap.dir, 'screening.csv'), 'utf8'));
  assert.equal(scr.length, 4);
  assert.ok(Number(scr.find(r => r.katottg === 'UA01').IDM_OD) > 0);
  assert.ok(snap.buffer.length > 1000);
});

test('API: /api/quality, /api/export і /api/snapshot', async () => {
  const dir = tmp();
  writeCsv(path.join(dir, 'crosswalk.csv'), CW);
  writeCsv(path.join(dir, 'open_data.csv'), OD);
  const server = await startServer({ port: 0, dataDir: dir });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const q = await (await fetch(`${base}/api/quality`)).json();
    assert.equal(q.total, 4);
    const ex = await fetch(`${base}/api/export`, { method: 'POST', body: JSON.stringify({ name: 'громади', header: ['Назва'], rows: [['Перша']], notes: [['Поле', 'Опис']] }) });
    assert.equal(ex.status, 200);
    assert.match(ex.headers.get('content-type'), /spreadsheetml/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await ex.arrayBuffer()));
    assert.deepEqual(wb.worksheets.map(w => w.name), ['Громади', 'Довідка', 'Кодова книга']);
    assert.equal((await fetch(`${base}/api/export`, { method: 'POST', body: '{"header":1}' })).status, 400);
    const snap = await fetch(`${base}/api/snapshot`, { method: 'POST' });
    assert.equal(snap.status, 200);
    assert.equal(fs.readdirSync(path.join(dir, 'snapshots')).length, 1);
    // знімки не потрапляють до вхідних даних платформи
    assert.equal((await (await fetch(`${base}/api/hromadas`)).json()).items.length, 4);
  } finally {
    server.close();
  }
});

test('screeningSensitivity: відтворюваний інтервал місця й мітка стабільності', () => {
  const codes = ['A', 'B'];
  const norms = [{ A: 1, B: 1 }, { A: 0.9, B: 0.1 }, { A: 0.1, B: 0.9 }, { A: 0, B: 0 }, { A: null, B: null }];
  const a = screeningSensitivity(codes, norms, { n: 200, seed: 7 }), b = screeningSensitivity(codes, norms, { n: 200, seed: 7 });
  assert.deepEqual(a, b);
  assert.equal(a.table[4], null); // без даних — без інтервалу
  assert.deepEqual([a.table[0].rank_p05, a.table[0].rank_p95], [1, 1]); // найкраща за обома — завжди перша
  assert.equal(a.table[3].rank_p95, 4);
  assert.ok(a.table[1].rank_p95 - a.table[1].rank_p05 >= 1); // місця 2 і 3 міняються залежно від ваг
  assert.equal(a.table[0].stability, 'стабільний');
  assert.equal(a.summary.hromadas, 4);
});

test('codebook: описано кожен індикатор і кожен стовпець скринінгу; рекомендації задано для OD', () => {
  const cb = codebook(CFG), cols = new Set(cb.map(r => r.column));
  for (const i of CFG.indicators) assert.ok(cols.has(i.code), i.code);
  const { records } = buildRecords(CFG, { crosswalk: CW, openData: OD });
  for (const h of screeningTable(CFG, records).header) assert.ok(cols.has(h), `кодова книга: ${h}`);
  for (const r of cb) assert.ok(r.name, r.column);
  for (const i of CFG.indicators.filter(x => x.source === 'OD')) assert.ok(i.actions?.length >= 2, `дії: ${i.code}`);
  assert.ok(CFG.platform.name);
});

test('API: кодова книга, медіана групи порівняння й інтервал місця', async () => {
  const dir = tmp();
  writeCsv(path.join(dir, 'crosswalk.csv'), CW.map((r, k) => ({ ...r, X_TYPE: r.hromada.split(' ')[1], X_POP: 3000 + k, X_WAR: k % 2 })));
  writeCsv(path.join(dir, 'open_data.csv'), OD);
  const server = await startServer({ port: 0, dataDir: dir });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const bytes = Buffer.from(await (await fetch(`${base}/api/codebook`)).arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // BOM для Excel
    assert.ok(bytes.toString('utf8', 3).startsWith('Стовпець,'));
    assert.match((await fetch(`${base}/api/codebook?format=xlsx`)).headers.get('content-type'), /spreadsheetml/);
    const list = await (await fetch(`${base}/api/hromadas`)).json();
    assert.equal(list.sensitivity.hromadas, 2);
    assert.ok(Number.isFinite(list.items.find(r => r.katottg === 'UA01').rank_p05));
    const prof = await (await fetch(`${base}/api/hromadas/UA02`)).json();
    assert.equal(prof.peer_median.type, 'сільська');
    assert.equal(prof.peer_median.n, 1); // єдина сільська громада Сумської області
    assert.equal(prof.similar.size, 'до 5 тис.');
    assert.equal(prof.similar.front, 1); // UA02 у зоні можливих бойових дій: схожі лише серед таких самих
    assert.equal(prof.similar.scope, 'country');
    assert.equal(prof.similar.n, 1); // UA04 — сільська, до 5 тис., теж прифронтова
    assert.deepEqual(prof.similar.items, []); // але в UA04 лише 2 з 5 показників — без індексу, тому не в переліку лідерів
    // медіани для еталонного стовпця «Порівняння»: країна і група схожих громад
    assert.equal(prof.country_median.n, 4);
    assert.ok(Number.isFinite(prof.country_median.IDM_OD));
    assert.equal(prof.similar.medians.n, 1);
    const meta = await (await fetch(`${base}/api/meta`)).json();
    assert.ok(meta.indicators.find(i => i.code === 'C4').actions.length >= 2);
  } finally {
    server.close();
  }
});
