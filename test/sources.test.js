// Тести конекторів на імітованих відповідях API (структура — за документацією та перевіреними
// відповідями Prozorro, data.gov.ua, OpenBudget). Мережа не використовується; дані умовні.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { writeCsv } from '../src/csv.js';
import * as context from '../src/sources/context.js';
import { decode } from '../src/sources/http.js';
import * as datagov from '../src/sources/datagov.js';
import { collectOpenData } from '../src/sources/index.js';
import * as katottg from '../src/sources/katottg.js';
import * as prozorro from '../src/sources/prozorro.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idm-'));
const quiet = () => {};

class FakeClient {
  constructor(routes) { this.routes = routes; } // [підрядок URL, відповідь]
  async getText(url) {
    const hit = this.routes.find(([key]) => url.includes(key));
    if (!hit) throw new Error(`неочікуваний URL ${url}`);
    return typeof hit[1] === 'string' ? hit[1] : JSON.stringify(hit[1]);
  }
  async getJson(url) { return JSON.parse(await this.getText(url)); }
}

const pe = (code, name = 'Умовна міська рада') => ({
  name, identifier: { scheme: 'UA-EDR', id: code }, address: { locality: 'м. Умовне', region: 'Дніпропетровська область' },
});
const tender = (id, code, method, cpv, amount, status = 'complete', created = '2025-03-01T10:00:00+02:00') => ({
  id, dateCreated: created, status, procurementMethodType: method, procuringEntity: pe(code),
  value: { amount, currency: 'UAH' }, items: [{ classification: { scheme: 'ДК021', id: cpv } }],
});

test('Prozorro: стрічка змін, індекс і індикатори', async () => {
  const page1 = { data: [
    { id: 't1', dateModified: '2025-01-02T00:00:00+02:00', procuringEntity: pe('111') },
    { id: 't2', dateModified: '2025-01-03T00:00:00+02:00', procuringEntity: pe('222', 'Інший') }],
  next_page: { uri: `${prozorro.API}/tenders?offset=PAGE2` } };
  const page2 = { data: [{ id: 't3', dateModified: '2025-02-01T00:00:00+02:00', procuringEntity: pe('111') }],
    next_page: { uri: `${prozorro.API}/tenders?offset=PAGE3` } };
  const client = new FakeClient([['offset=PAGE2', page2], ['offset=PAGE3', { data: [] }], ['tenders?limit=1000&offset=', page1]]);
  const dir = tmp();
  const { index, buyers } = await prozorro.crawlFeed(client, 2025, dir, { log: quiet, until: new Date('2025-02-20') });
  assert.deepEqual(new Set(index.map(r => r.id)), new Set(['t1', 't2', 't3']));
  assert.equal(buyers.find(b => b.edrpou === '111').n, 2);
  assert.ok(fs.existsSync(path.join(dir, 'prozorro_index_2025.csv.gz')));
  const again = await prozorro.crawlFeed(new FakeClient([]), 2025, dir, { log: quiet }); // з кешу, без мережі
  assert.equal(again.index.length, 3);

  const ind = prozorro.indicators([
    tender('t1', '111', 'aboveThreshold', '72260000-5', 300),
    tender('t3', '111', 'reporting', '09310000-5', 700),
    tender('t4', '111', 'reporting', '48000000-8', 1000, 'complete', '2024-12-30T10:00:00+02:00'),
    tender('t5', '111', 'aboveThreshold', '30213000-5', 500, 'cancelled'),
  ], { 111: 'UA01' }, 2025);
  assert.equal(ind.UA01.O3, 30); // 300 з 1000
  assert.equal(ind.UA01.C4, 30); // конкурентна лише t1
});

test('data.gov.ua: організації та набори даних', async () => {
  const orgs = { result: [
    { id: 'u1', name: 'umovna-rada', title: 'Умовна рада', package_count: 3, extras: [{ key: 'Регіон', value: 'Вінницька область' }] },
    { id: 'u2', name: 'insha', title: 'Інша' }] };
  const pk = { result: { count: 3, results: [
    { title: 'Дані про надані адміністративні послуги', metadata_modified: '2025-06-01T00:00:00.123456' },
    { title: 'Бюджет', metadata_modified: '2025-11-01T00:00:00' },
    { title: 'Старий набір', metadata_modified: '2022-01-01T00:00:00' }] } };
  const client = new FakeClient([['offset=1000', { result: [] }], ['organization_list', orgs], ['package_search', pk]]);
  const df = await datagov.organizations(client, { log: quiet });
  assert.deepEqual(df.map(r => [r.org_name, r.region]), [['umovna-rada', 'Вінницька область'], ['insha', '']]);
  const ind = await datagov.indicators(client, { UA01: ['umovna-rada'] }, 2025);
  assert.deepEqual(ind.UA01, { C1: 2, C6: 1, datagov_orgs: 1 });
});

test('data.gov.ua: зіставлення за назвою ради', () => {
  const o = (name, title, region = '') => ({ org_name: name, title, region });
  const orgs = [
    o('dep', 'Департамент освіти Вінницької міської ради'),
    o('vmr', 'Вінницька міська рада'),
    o('ova', 'Вінницька обласна військова адміністрація'),
    o('vhut', 'Вінницько-Хутірська сільська рада'),
    o('p1', 'Петрівська сільська рада', 'Кіровоградська область'),
    o('p2', 'Петрівська сільська рада', 'Київська область'),
    o('m1', 'Михайлівська сільська рада'),
    o('m2', 'Михайлівська сільська рада'),
    o('k', "Кам’янська міська рада", 'Дніпропетровська обл.'),
  ];
  const v = datagov.matchHromada(orgs, 'Вінницька', 'Вінницька');
  assert.deepEqual(v, { status: 'auto', orgs: ['vmr', 'dep'], candidates: [] }); // рада першою; ОВА та «Вінницько-…» не беруться
  assert.deepEqual(datagov.matchHromada(orgs, 'Петрівська', 'Київська').orgs, ['p2']);
  assert.equal(datagov.matchHromada(orgs, 'Петрівська', 'Одеська').status, 'none');
  assert.equal(datagov.matchHromada(orgs, 'Михайлівська', 'Сумська').status, 'ambiguous');
  assert.deepEqual(datagov.matchHromada(orgs, "Кам'янська міська", 'Дніпропетровська').orgs, ['k']);
  assert.equal(datagov.matchHromada(orgs, 'Умовненська', 'X').status, 'none');
});

async function writeXlsx(file, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('1');
  rows.forEach(r => ws.addRow(r));
  await wb.xlsx.writeFile(file);
}

test('Кодифікатор і статус території', async () => {
  const dir = tmp();
  const cod = path.join(dir, 'k.xlsx');
  await writeXlsx(cod, [['Кодифікатор'], [],
    ['Перший рівень', 'Другий рівень', 'Третій рівень', 'Четвертий рівень', 'Додатковий рівень', 'Категорія об’єкта', 'Назва об’єкта'],
    ['UA12000000000090772', null, null, null, null, 'O', 'Дніпропетровська'],
    ['UA12000000000090772', 'UA12020000000022387', null, null, null, 'P', "Кам'янський"],
    ['UA12000000000090772', 'UA12020000000022387', 'UA12020010000048326', null, null, 'H', 'Умовненська'],
    ['UA12000000000090772', 'UA12020000000022387', 'UA12020010000048326', 'UA12020010010012345', null, 'C', 'Умовне'],
    ['UA05000000000010236', 'UA05020000000026686', 'UA05020010000098765', null, null, 'H', 'Іншанська']]);
  const rows = await katottg.readCodifier(cod);
  const h = katottg.hromadas(rows, 'UA12');
  assert.deepEqual(h.map(r => r.katottg), ['UA12020010000048326']);
  assert.equal(h[0].oblast, 'Дніпропетровська');
  const war = path.join(dir, 'war.xlsx');
  await writeXlsx(war, [
    ['Дніпропетровська', "Кам'янський", 'Умовненська', 'с. Умовне', 'UA12020010010012345', 'Території можливих бойових дій', '01.03.2025', null],
    ['Вінницька', 'x', 'Іншанська', 'x', 'UA05020010000098765', 'Території активних бойових дій', '01.03.2022', '30.04.2022']]);
  const ws = await context.warStatus([war], katottg.settlementToHromada(rows));
  assert.deepEqual(ws, { UA12020010000048326: 1 }); // другий запис завершено
});

test('OpenBudget: сума листових кодів за останній місяць', async () => {
  const head = 'REP_PERIOD;FUND_TYP;COD_BUDGET;COD_INCO;NAME_INC;FAKT_AMT\n';
  const rows = '11.2025;C;0000000000;10000000;Податкові;900\n'
    + '12.2025;C;0000000000;10000000;Податкові;1000\n'
    + '12.2025;C;0000000000;11010000;ПДФО;600\n'
    + '12.2025;C;0000000000;11020000;Інші;400\n'
    + '12.2025;C;0000000000;41000000;Трансферти;500\n';
  assert.equal(await context.revenues(new FakeClient([['localBudgetData', head + rows]]), '0000000000', 2025), 1500);
  // рядки T («разом») дублюють фонди: беремо лише їх
  const withTotal = head + rows + rows.replaceAll(';C;', ';T;');
  assert.equal(await context.revenues(new FakeClient([['localBudgetData', withTotal]]), '0000000000', 2025), 1500);
});

test('декодування windows-1251', () => {
  const bytes = Uint8Array.from([0xc4, 0xee, 0xf5, 0xee, 0xe4, 0xe8]);
  assert.equal(decode(bytes, 'windows-1251'), 'Доходи');
  assert.equal(decode(new TextEncoder().encode('Доходи'), 'utf-8'), 'Доходи');
  assert.equal(decode(new TextEncoder().encode('Доходи'), 'windows-1251'), 'Доходи'); // UTF-8 з хибною міткою
});

test('Збір відкритих даних від початку до кінця', async () => {
  const dir = tmp();
  const cw = path.join(dir, 'cw.csv');
  writeCsv(cw, [
    { katottg: 'UA01', hromada: 'Умовна', oblast: 'X', edrpou: '111;333', budget_code: '', X_POP: '10000' },
    { katottg: 'UA02', hromada: 'Без даних', oblast: 'X', edrpou: '', budget_code: '' }]);
  const idx = { data: [{ id: 't1', dateModified: '2025-01-02T00:00:00+02:00', procuringEntity: pe('333') },
    { id: 't9', dateModified: '2025-01-03T00:00:00+02:00', procuringEntity: pe('999') }] };
  const client = new FakeClient([
    ['tenders/t1', { data: tender('t1', '333', 'aboveThreshold', '48000000-8', 100) }],
    ['tenders?limit=1000&offset=', idx],
    ['organization_list', { result: [] }],
  ]);
  const out = await collectOpenData(cw, { year: 2025, cacheDir: path.join(dir, 'cache'), skip: new Set(['openbudget']), log: quiet, client });
  const u1 = out.find(r => r.katottg === 'UA01'), u2 = out.find(r => r.katottg === 'UA02');
  assert.equal(u1.O3, 100);
  assert.equal(u1.C1, 0); // ради немає на порталі — справжній нуль
  assert.equal(u1.datagov_match, 'none');
  assert.equal(u2.O3, undefined); // без ЄДРПОУ — пропуск, а не нуль
});

test('data.gov.ua: збір за назвою, ручне значення та неоднозначність', async () => {
  const dir = tmp();
  const cw = path.join(dir, 'cw.csv');
  writeCsv(cw, [
    { katottg: 'UA05', hromada: 'Вінницька', oblast: 'Вінницька', edrpou: '', budget_code: '' },
    { katottg: 'UA06', hromada: 'Михайлівська', oblast: 'Сумська', edrpou: '', budget_code: '' },
    { katottg: 'UA07', hromada: 'Михайлівська', oblast: 'Сумська', edrpou: '', budget_code: '', datagov_org: 'm2' }]);
  const orgs = { result: [
    { id: 'f22d', name: 'vinnytska-miska-rada', title: 'Вінницька міська рада' },
    { id: 'zzz', name: 'vinnytska-ova', title: 'Вінницька обласна військова адміністрація' },
    { id: 'm1', name: 'm1', title: 'Михайлівська сільська рада' },
    { id: 'm2', name: 'm2', title: 'Михайлівська сільська рада' }] };
  const pk = { result: { count: 1, results: [{ title: 'Бюджет', metadata_modified: '2025-05-01T00:00:00' }] } };
  const client = new FakeClient([['offset=1000', { result: [] }], ['organization_list', orgs], ['package_search', pk]]);
  const res = await collectOpenData(cw, { year: 2025, cacheDir: path.join(dir, 'c'), skip: new Set(['prozorro', 'openbudget']), log: quiet, client });
  const by = Object.fromEntries(res.map(r => [r.katottg, r]));
  assert.deepEqual([by.UA05.C1, by.UA05.datagov_orgs, by.UA05.datagov_match], [1, 1, 'auto']); // ОВА відкинута
  assert.deepEqual([by.UA06.C1, by.UA06.datagov_match], [undefined, 'ambiguous']); // порожньо, а не нуль
  assert.deepEqual([by.UA07.C1, by.UA07.datagov_match], [1, 'manual']);
});

test('OpenBudget: довідники КАТОТТГ і бюджетів → перелік громад із кодами бюджетів', async () => {
  const { budgetCodes, codifier, hromadaType } = await import('../src/sources/dictionaries.js');
  assert.equal(hromadaType('Бюджет Вінницької міської територіальної громади'), 'міська');
  assert.equal(hromadaType('Бюджет Косоньської сільської територіальної громади'), 'сільська');
  const budgets = [
    { katottg: 'UA05020030000031457', codebudg: '0253600000', namebudg: 'Бюджет Вінницької міської територіальної громади', beginDate: '2024-01-01', endDate: null },
    { katottg: 'UA65100150000057191', codebudg: '2155300000', namebudg: 'Бюджет Херсонської міської територіальної громади', beginDate: '2021-01-01', endDate: '2025-12-31' },
    { katottg: 'UA65100150000057191', codebudg: '2155310000', namebudg: 'Бюджет Херсонської міської територіальної громади', beginDate: '2025-01-01', endDate: null },
    { katottg: 'UA99', codebudg: '1', namebudg: 'старий', beginDate: '2020-01-01', endDate: '2022-12-31' },
    { katottg: 'UA05020030010012345', codebudg: '9', namebudg: 'бюджет села', beginDate: '2020-01-01', endDate: null }];
  const codes = budgetCodes(budgets, ['UA05020030000031457', 'UA65100150000057191', 'UA99'], 2025);
  assert.deepEqual(Object.keys(codes).sort(), ['UA05020030000031457', 'UA65100150000057191']);
  assert.equal(codes.UA05020030000031457.budget_code, '0253600000');
  assert.equal(codes.UA65100150000057191.budget_code, '2155310000'); // діючий запис без дати припинення
  const client = new FakeClient([['items/KATOTTG', [
    { level1: 'UA05000000000010236', category: 'O', nameNp: 'Вінницька' },
    { level1: 'UA05000000000010236', level2: 'UA05020000000026686', category: 'P', nameNp: 'Вінницький' },
    { level1: 'UA05000000000010236', level2: 'UA05020000000026686', level3: 'UA05020030000031457', category: 'H', nameNp: 'Вінницька' },
    { level1: 'UA01000000000013043', level2: 'UA01020000000022387', level3: 'UA01020010000048857', category: 'H', nameNp: 'Кримська' }]],
  ['items/BUDG', budgets]]);
  const { buildCrosswalk } = await import('../src/sources/index.js');
  const cw = await buildCrosswalk({ client, year: 2025 });
  assert.equal(cw.length, 1); // Крим не включається
  assert.deepEqual([cw[0].hromada, cw[0].oblast, cw[0].raion, cw[0].budget_code, cw[0].X_TYPE],
    ['Вінницька міська', 'Вінницька', 'Вінницький', '0253600000', 'міська']);
  assert.equal(codifier.length, 1);
});

test('data.gov.ua: тип громади в назві відсікає однойменну раду іншого типу', () => {
  const orgs = [
    { org_name: 'kr-miska', title: 'Криворізька міська рада', region: '' },
    { org_name: 'kr-osvita', title: 'Управління освіти Криворізької міської ради', region: '' }];
  assert.equal(datagov.matchHromada(orgs, 'Криворізька сільська', 'Херсонська').status, 'none');
  assert.deepEqual(datagov.matchHromada(orgs, 'Криворізька міська', 'Дніпропетровська').orgs, ['kr-miska', 'kr-osvita']);
  assert.equal(datagov.matchHromada(orgs, 'Криворізька', 'Дніпропетровська').status, 'auto'); // без типу — як раніше
});

test('Prozorro: розпорядники громади за назвою ради, типом і областю', () => {
  const b = (edrpou, name, region = 'Вінницька область', n = 1) => ({ edrpou, name, region, n });
  const buyers = [
    b('1', 'ВІННИЦЬКА МІСЬКА РАДА', 'Вінницька область', 50),
    b('2', 'Департамент освіти Вінницької міської ради', 'Вінницька область', 90),
    b('3', 'КНП «Вінницька міська клінічна лікарня» Вінницької міської ради'),
    b('4', 'Комунальне підприємство «Вінницяоблтеплоенерго» Вінницької міської ради'),
    b('5', 'Вінницька міська рада', 'Одеська область'),
    b('6', 'Петрівська сільська рада', 'Київська область'), b('7', 'Петрівська сільська рада', 'Київська область'),
    b('8', 'Виконавчий комітет Вінницької міської ради')];
  const m = prozorro.matchBuyers(buyers, 'Вінницька міська', 'Вінницька', datagov.councilPatterns);
  assert.equal(m.status, 'auto');
  assert.deepEqual(m.edrpou, ['1', '2', '8']); // рада першою; КНП і КП не беруться; інша область — теж
  assert.equal(prozorro.matchBuyers(buyers, 'Петрівська сільська', 'Київська', datagov.councilPatterns).status, 'ambiguous');
  assert.equal(prozorro.matchBuyers(buyers, 'Вінницька сільська', 'Вінницька', datagov.councilPatterns).status, 'none');
});

test('Prozorro: відтворюване перемішування черги та режим лише кешу', async () => {
  const ids = Array.from({ length: 50 }, (_, k) => `t${k}`);
  const a = prozorro.seededShuffle(ids, 7), b = prozorro.seededShuffle(ids, 7);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, ids);
  assert.deepEqual([...a].sort(), [...ids].sort());
  const dir = tmp();
  const cacheFile = path.join(dir, 'tenders.jsonl');
  fs.writeFileSync(cacheFile, JSON.stringify(tender('t1', '111', 'aboveThreshold', '72260000-5', 300)) + '\n{"id":"обірв');
  const got = await prozorro.fetchTenders(new FakeClient([]), ['t1', 't2'], { log: quiet, cacheFile, cacheOnly: true });
  assert.deepEqual(got.map(t => t.id), ['t1']);
});
