// Тести шару даних і API платформи на умовних даних. Мережа не використовується.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import YAML from 'yaml';
import { loadConfig } from '../src/config.js';
import { writeCsv } from '../src/csv.js';
import { buildRecords, mergeByKey, oblastMedians, summary } from '../src/platform.js';
import { writeTemplate } from '../src/selfassessment.js';
import { startServer } from '../src/server.js';

const CFG = loadConfig();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idm-pl-'));

async function filledSurvey(file, katottg, value = 0.6) {
  await writeTemplate(CFG, file, katottg, 'Умовна');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.getWorksheet('Анкета');
  let start = 0;
  ws.eachRow((row, n) => { if (!start && row.getCell(1).value === 'Код') start = n + 1; });
  for (let r = start; r <= ws.rowCount; r++) {
    const ind = CFG.indicators.find(x => x.code === ws.getRow(r).getCell(1).value);
    const [lo, hi] = ind.goalposts;
    ws.getRow(r).getCell(7).value = ind.direction === -1 ? hi - value * (hi - lo) : lo + value * (hi - lo);
  }
  await wb.xlsx.writeFile(file);
}

test('mergeByKey: пізніші непорожні значення мають перевагу, порожні не затирають', () => {
  const m = mergeByKey([[{ katottg: 'UA1', C1: '5', hromada: 'А' }], [{ katottg: 'UA1', C1: '', C6: '1' }, { katottg: '', C1: '9' }]]);
  assert.deepEqual(m.get('UA1'), { katottg: 'UA1', C1: '5', hromada: 'А', C6: '1' });
  assert.equal(m.size, 1);
});

test('buildRecords: перелік із таблиці відповідностей, відсутнє — null, а не 0', () => {
  const { records } = buildRecords(CFG, {
    crosswalk: [
      { katottg: 'UA01', hromada: 'Перша', oblast: 'Сумська', budget_code: '1' },
      { katottg: 'UA02', hromada: 'Друга', oblast: 'Сумська' },
      { katottg: 'UA03', hromada: 'Третя', oblast: 'Львівська' }],
    openData: [
      { katottg: 'UA01', C1: '10', C6: '1', T6: '9', datagov_match: 'auto', datagov_orgs: '2', datagov_org_names: 'a;b', revenues: '1000', X_POP: '10' },
      { katottg: 'UA02', C1: '2', C6: '0', T6: '3' },
      { katottg: 'UA03', C1: '5' }], // лише 1 з 5 показників — недостатньо для індексу
  });
  assert.equal(records.length, 3);
  const [a, b, c] = records;
  assert.equal(a.raw.C1, 10);
  assert.equal(a.raw.O3, null);
  assert.equal(a.norm.O3, null);
  assert.ok(a.IDM_OD > b.IDM_OD);
  assert.equal(c.IDM_OD, null); // лише 1 з 5 показників — недостатньо даних для індексу
  assert.equal(c.od_insufficient, true);
  assert.equal(c.raw.C1, 5);
  assert.equal(a.IDM, null); // без анкети повного індексу немає
  assert.equal(a.level_name, 'немає анкети');
  assert.deepEqual(a.datagov.orgs, ['a', 'b']);
  assert.equal(a.context.X_REV_PC, 100);
  assert.deepEqual([a.rank.IDM_OD, b.rank.IDM_OD, c.rank.IDM_OD], [1, 2, null]);
  assert.deepEqual([a.rank.IDM_OD_oblast, b.rank.IDM_OD_oblast], [1, 2]);
  const med = oblastMedians(CFG, records, 'Сумська');
  assert.equal(med.n, 2);
  assert.equal(med.raw.C1, 6);
});

test('buildRecords: анкета дає IDM, IRO і рівень', () => {
  const survey = Object.fromEntries(CFG.indicators.filter(i => i.source !== 'OD').map(i => [i.code, i.goalposts[1]]));
  const { records } = buildRecords(CFG, {
    openData: [{ katottg: 'UA01', hromada: 'Умовна громада 1', C1: 3, C6: 1, O3: 1, C4: 50 }],
    surveys: [{ katottg: 'UA01', ...survey }],
  });
  const r = records[0];
  assert.equal(r.has_survey, true);
  assert.ok(r.IDM > 0.5 && r.IRO > 0.5);
  assert.ok(Number.isFinite(r.level));
});

test('API: перелік, профіль, анкета, помилки', async () => {
  const dir = tmp();
  writeCsv(path.join(dir, 'crosswalk.csv'), [
    { katottg: 'UA01', hromada: 'Перша', oblast: 'Сумська' }, { katottg: 'UA02', hromada: 'Друга', oblast: 'Сумська' }]);
  writeCsv(path.join(dir, 'open_data.csv'), [{ katottg: 'UA01', C1: 4, C6: 1 }]);
  const server = await startServer({ port: 0, dataDir: dir });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p, o) => { const r = await fetch(base + p, o); return { status: r.status, body: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.arrayBuffer() }; };
  try {
    const meta = await get('/api/meta');
    assert.equal(meta.body.indicators.length, 24);
    // словник метрик: зрозумілі назви й пояснення для кожного індикатора та індексу
    for (const i of meta.body.indicators) assert.ok(i.short_name && i.plain && i.why && i.unit, `словник: ${i.code}`);
    for (const k of ['IDM_OD', 'IDM', 'IRO', 'level', 'typology', 'od_coverage', 'prozorro_coverage']) assert.ok(meta.body.glossary[k]?.plain, `глосарій: ${k}`);
    assert.equal(meta.body.data.count, 2);
    assert.equal(meta.body.datasets, undefined); // окремого демо-набору немає

    const list = await get('/api/hromadas');
    assert.equal(list.body.items.length, 2);
    assert.equal(list.body.items.find(r => r.katottg === 'UA02').IDM_OD, null);

    const prof = await get('/api/hromadas/UA01');
    assert.equal(prof.status, 200);
    assert.equal(prof.body.raw.C1, 4);
    assert.equal(prof.body.oblast_median.n, 2);
    assert.equal(prof.body.oblast_total, 2);

    assert.equal((await get('/api/hromadas/UA99')).status, 404);
    assert.equal((await get('/api/hromadas/..%2Fetc')).status, 400);
    assert.equal((await get('/../package.json')).status, 404);

    const tpl = await get('/api/hromadas/UA01/template');
    assert.equal(tpl.status, 200);
    assert.ok(tpl.body.byteLength > 1000);

    // анкета іншої громади відхиляється, своя — зберігається й дає повний індекс
    const f = path.join(tmp(), 'a.xlsx');
    await filledSurvey(f, 'UA02');
    const wrong = await get('/api/hromadas/UA01/survey', { method: 'POST', body: fs.readFileSync(f) });
    assert.equal(wrong.status, 400);
    await filledSurvey(f, 'UA01');
    const ok = await get('/api/hromadas/UA01/survey', { method: 'POST', body: fs.readFileSync(f) });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.filled, 18);
    assert.ok(fs.existsSync(path.join(dir, 'surveys', 'anketa_UA01.xlsx')));
    const after = await get('/api/hromadas/UA01');
    assert.equal(after.body.has_survey, true);
    assert.ok(Number.isFinite(after.body.IDM));

    const page = await (await fetch(base + '/')).text();
    assert.match(page, /ГромадаПульс/);
    assert.doesNotMatch(page, /data-ds=|Демо/); // перемикача демо-даних більше немає
  } finally {
    server.close();
  }
});

test('API: оновлення відкритих даних громади зберігається в open_data.csv', async () => {
  const dir = tmp();
  writeCsv(path.join(dir, 'crosswalk.csv'), [{ katottg: 'UA01', hromada: 'Перша', oblast: 'Сумська', budget_code: '123' }]);
  const calls = [];
  const collect = async (cw, opts) => {
    calls.push(opts.skip);
    opts.log('імітація');
    return [{ katottg: 'UA01', hromada: 'Перша', C1: 7, C6: 0, datagov_match: 'auto', revenues: NaN, year: 2025 }];
  };
  const server = await startServer({ port: 0, dataDir: dir, collect });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let job = await (await fetch(`${base}/api/hromadas/UA01/fetch`, { method: 'POST', body: JSON.stringify({ sources: ['datagov'], year: 2025 }) })).json();
    for (let i = 0; i < 50 && job.status === 'running'; i++) {
      await new Promise(r => setTimeout(r, 20));
      job = await (await fetch(`${base}/api/jobs/${job.id}`)).json();
    }
    assert.equal(job.status, 'done');
    assert.deepEqual([...calls[0]].sort(), ['openbudget', 'prozorro']);
    const prof = await (await fetch(`${base}/api/hromadas/UA01`)).json();
    assert.equal(prof.raw.C1, 7);
    assert.equal(prof.year, 2025);
  } finally {
    server.close();
  }
});

test('summary: тип громади, значення OD-показників і покриття Prozorro для переліку', () => {
  const { records } = buildRecords(CFG, {
    crosswalk: [{ katottg: 'UA01', hromada: 'Перша сільська', oblast: 'Сумська', X_TYPE: 'сільська' }],
    openData: [{ katottg: 'UA01', C1: '3', O3: '2.5', C4: '40', prozorro_match: 'auto', prozorro_coverage: '0.25', prozorro_n_index: '8', prozorro_edrpou: '111;222' }],
  });
  const s = summary(records[0]);
  assert.equal(s.X_TYPE, 'сільська');
  assert.deepEqual(s.raw, { C1: 3, C6: null, O3: 2.5, C4: 40, O6: null, T6: null });
  assert.equal(s.prozorro_coverage, 0.25);
  assert.equal(s.prozorro_match, 'auto');
  assert.equal(s.rank_OD_oblast, 1);
  assert.deepEqual(records[0].prozorro, { match: 'auto', coverage: 0.25, n: null, n_index: 8, edrpou: '111;222' });
});

test('інтерфейс: app.js синтаксично коректний і всі пояснення посилаються на відомі терміни', async () => {
  const { execFileSync } = await import('node:child_process');
  const file = path.join(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '..', 'web', 'app.js');
  execFileSync(process.execPath, ['--check', file]);
  execFileSync(process.execPath, ['--check', path.join(path.dirname(file), 'map.js')]);
  assert.ok(fs.existsSync(path.join(path.dirname(file), 'data', 'hromadas_map.json')), 'межі громад для мапи');
  const src = fs.readFileSync(file, 'utf8');
  const glossary = YAML.parse(fs.readFileSync(path.join(path.dirname(file), '..', 'config', 'indicators.yaml'), 'utf8')).glossary;
  const known = new Set([...CFG.indicators.map(i => i.code), ...Object.keys(glossary), ...Object.keys(CFG.subindices)]);
  const used = [...src.matchAll(/info\('([A-Za-z0-9_]+)'\)|term: '([A-Za-z0-9_]+)'/g)].map(m => m[1] || m[2]);
  assert.ok(used.length > 10);
  for (const c of used) assert.ok(known.has(c), `невідомий термін у підказці: ${c}`);
});
