// Тести підготовки меж громад для мапи. Мережа не використовується.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bareName, buildMap, joinBoundaries, simplify } from '../src/geo.js';

const sq = (x, y, s = 1) => ({ type: 'Polygon', coordinates: [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]] });
const feat = (pcode, name, oblast, geom) => ({ type: 'Feature', properties: { adm3_pcode: pcode, adm3_name1: name, adm1_name1: oblast }, geometry: geom });

test('joinBoundaries: спершу за префіксом КАТОТТГ, потім за назвою та областю', () => {
  const features = [
    feat('UA0502001', 'Агрономічна', 'Вінницька', sq(28, 49)),
    feat('UA0502003', 'Вінницька', 'Вінницька', sq(29, 49)),
    feat('UA1202005', 'Петрівська', 'Дніпропетровська', sq(34, 48)), // код змінився, назва та сама
    feat('UA4402007', 'Петрівська', 'Луганська', sq(38, 49)), // однойменна в іншій області
    feat('UA0102003', 'Ароматненська', 'Автономна Республіка Крим', sq(34, 44)),
  ];
  const hromadas = [
    { katottg: 'UA05020010000053508', hromada: 'Агрономічна сільська', oblast: 'Вінницька' },
    { katottg: 'UA05020030000031457', hromada: 'Вінницька міська', oblast: 'Вінницька' },
    { katottg: 'UA12999990000000000', hromada: 'Петрівська селищна', oblast: 'Дніпропетровська' },
    { katottg: 'UA99999990000000000', hromada: 'Невідома сільська', oblast: 'Сумська' },
  ];
  const j = joinBoundaries(features, hromadas);
  assert.equal(j.byCode, 2);
  assert.equal(j.byName, 1);
  assert.equal(j.byKatottg.get('UA12999990000000000').properties.adm3_pcode, 'UA1202005');
  assert.deepEqual(j.leftovers.map(h => h.hromada), ['Невідома сільська']);
  assert.deepEqual(j.unused.map(f => f.properties.adm3_pcode).sort(), ['UA0102003', 'UA4402007']);
  assert.equal(bareName('Вінницька міська територіальна громада'), 'вінницька');
});

test('simplify: прибирає точки на прямій, зберігає вершини', () => {
  const line = [[0, 0], [1, 0.01], [2, 0], [2, 2], [0, 2]];
  assert.deepEqual(simplify(line, 0.1), [[0, 0], [2, 0], [2, 2], [0, 2]]);
});

test('buildMap: компактні SVG-шляхи для громад і областей', () => {
  const adm3 = { features: [feat('UA0502001', 'А', 'Вінницька', sq(28, 49)), feat('UA0502003', 'Б', 'Вінницька', { type: 'MultiPolygon', coordinates: [sq(29, 49).coordinates, sq(29.5, 50, 0.1).coordinates] })] };
  const adm1 = { features: [{ properties: { adm1_name1: 'Вінницька' }, geometry: sq(28, 49, 2.2) }] };
  const { map, join } = buildMap(adm3, adm1, [
    { katottg: 'UA05020010000053508', hromada: 'А сільська', oblast: 'Вінницька' },
    { katottg: 'UA05020030000031457', hromada: 'Б міська', oblast: 'Вінницька' }], { width: 1000 });
  assert.equal(join.byKatottg.size, 2);
  assert.equal(map.width, 1000);
  assert.ok(map.height > 0);
  assert.equal(map.hromadas.length, 2);
  for (const h of map.hromadas) assert.match(h.d, /^m-?\d+[ -]?\d+l[-\d ]+z(m[-\d ]+l[-\d ]+z)*$/);
  assert.equal((map.hromadas[1].d.match(/z/g) || []).length, 2); // обидва полігони мультиполігону
  assert.equal(map.oblasts[0].n, 'Вінницька');
});
