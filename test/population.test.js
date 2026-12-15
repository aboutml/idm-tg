// Тести імпорту населення, розмірних груп і валідації. Мережа не використовується.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchPopulation, parsePopulation } from '../src/sources/population.js';
import { moransI, sizeBand, validation } from '../src/validation.js';

test('parsePopulation + matchPopulation: код КАТОТТГ, варіанти підписів, запасне зіставлення за назвою', () => {
  const rows = [
    ['attributes', 'code', 'data'],
    ['Вінницька область, усього', 'UA05000000000010236', '1509515'],
    ['Агрономічна сільська ТГ, усього', 'UA05020010000053508', '9361'],
    ['Міське населення', '', '0'],
    ['с. Агрономічне', 'UA05020010010058853', '4215'],
    ['Вороновицька селищна ТГ,  усього', 'UA05020050000063116', '17127'],
    ['Херсонська область, усього', 'UA65000000000030969', '1001598'],
    ['Калинівська селищна ОТГ, усього', 'UA65020090000016354', '3341'],
  ];
  const pop = parsePopulation(rows);
  assert.equal(pop.byCode.size, 3); // населені пункти й підсумки області не плутаються з громадами
  const m = matchPopulation(pop, [
    { katottg: 'UA05020010000053508', hromada: 'Агрономічна сільська', oblast: 'Вінницька' },
    { katottg: 'UA05029990000000000', hromada: 'Вороновицька селищна', oblast: 'Вінницька' }, // інший код — за назвою
    { katottg: 'UA65020090000016354', hromada: 'Калинівська селищна', oblast: 'Херсонська' },
    { katottg: 'UA99', hromada: 'Невідома', oblast: 'Сумська' }]);
  assert.equal(m.byCode, 2);
  assert.equal(m.byName, 1);
  assert.deepEqual(m.rows.map(r => r.X_POP), [9361, 17127, 3341]);
  assert.equal(m.rows[0].X_POP_date, '2022-01-01');
  assert.deepEqual(m.leftovers.map(h => h.katottg), ['UA99']);
});

test('sizeBand: межі груп', () => {
  assert.equal(sizeBand(4999).label, 'до 5 тис.');
  assert.equal(sizeBand(5000).label, '5–10 тис.');
  assert.equal(sizeBand(150000).label, 'понад 100 тис.');
  assert.equal(sizeBand(null), null);
});

test("moransI: кластер дає додатне I, шахівниця — від'ємне", () => {
  // ланцюжок 1-2-3-4-5-6: перша половина висока, друга низька
  const nb = { a: ['b'], b: ['a', 'c'], c: ['b', 'd'], d: ['c', 'e'], e: ['d', 'f'], f: ['e'] };
  const cluster = moransI({ a: 1, b: 1, c: 1, d: 0, e: 0, f: 0 }, nb, { permutations: 199 });
  const checker = moransI({ a: 1, b: 0, c: 1, d: 0, e: 1, f: 0 }, nb, { permutations: 199 });
  assert.ok(cluster.I > 0.4, String(cluster.I));
  assert.ok(checker.I < -0.9, String(checker.I));
  assert.equal(cluster.n, 6);
});

test('validation: кореляції з населенням і доходами, медіани за розміром', () => {
  const records = Array.from({ length: 20 }, (_, k) => ({
    katottg: `UA${k}`, IDM_OD: k / 20, context: { X_POP: 1000 * (k + 1) * 1000 / 20, X_REV_PC: 20 - k, X_MDT: null },
  }));
  const v = validation(records, null);
  assert.equal(v.spearman.X_POP.rho, 1);
  assert.equal(v.spearman.X_REV_PC.rho, -1);
  assert.equal(v.spearman.X_MDT, null);
  assert.equal(v.moran, null);
  assert.equal(v.by_size.reduce((a, b) => a + b.n, 0), 20);
});

test('warStatus: чотири рівні, знятий статус не враховується, найвищий статус громади', async () => {
  const { applyWarRow, warSeverity } = await import('../src/sources/context.js');
  assert.equal(warSeverity('Території активних бойових дій'), 2);
  assert.equal(warSeverity('Тимчасово окупована Російською Федерацією територія'), 3);
  assert.equal(warSeverity('Території можливих бойових дій'), 1);
  const code = k => `UA${String(k).padStart(17, '0')}`;
  const map = { [code(1)]: 'H1', [code(2)]: 'H1', [code(3)]: 'H2' };
  const st = {};
  applyWarRow(['Харківська', code(1), 'Території можливих бойових дій', '24.02.2022', ''], map, st);
  applyWarRow(['Харківська', code(2), 'Території активних бойових дій', '01.03.2022', ''], map, st);
  applyWarRow(['Харківська', code(3), 'Тимчасово окупована', '24.02.2022', '11.11.2022'], map, st); // деокупована
  assert.deepEqual(st, { H1: 2 });
});

test('docxXmlRows: клітинки таблиці Word, розбиті на кілька фрагментів тексту', async () => {
  const { docxXmlRows } = await import('../src/sources/context.js');
  const xml = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Харківська</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>UA6312</w:t></w:r><w:r><w:t xml:space="preserve">0270000025519</w:t></w:r></w:p></w:tc>'
    + '<w:tc><w:p><w:r><w:t>Тимчасово окупована &amp; ін.</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  assert.deepEqual(docxXmlRows(xml), [['Харківська', 'UA63120270000025519', 'Тимчасово окупована & ін.']]);
});
