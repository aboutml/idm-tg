// Тести нових джерел: видатки на інформатизацію (OpenBudget) і перевірка сайтів громад. Мережа не використовується.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseProgramExpenses } from '../src/sources/context.js';
import { analyzeHtml, latestDate, parseHromadaPage, parseListPage, robotsDisallowsRoot, websiteScore } from '../src/sources/websites.js';

test('parseProgramExpenses: останній місяць, підсумкові рядки програм, 7520 + 7530', () => {
  const h = 'REP_PERIOD;FUND_TYP;COD_BUDGET;COD_CONS_MB_PK;COD_CONS_MB_PK_NAME;COD_CONS_MB_FK;COD_CONS_MB_FK_NAME;COD_CONS_EK;COD_CONS_EK_NAME;ZAT_AMT;PLANS_AMT;FAKT_AMT';
  const rows = [
    '11.2025;T;01;0150;Апарат;0111;;0000;;0;0;500',
    '12.2025;T;01;0150;Апарат;0111;;0000;;0;0;900',
    '12.2025;T;01;0150;Апарат;0111;;2240;Послуги;0;0;300', // деталізація за економічним кодом — не додається вдруге
    '12.2025;T;01;7520;Інформатизація;0460;;0000;;0;0;60',
    '12.2025;T;01;0117530;Зв’язок;0460;;0000;;0;0;40',
    '12.2025;C;01;7520;Інформатизація;0460;;0000;;0;0;55', // загальний фонд окремо — при наявності T ігнорується
  ];
  const e = parseProgramExpenses([h, ...rows].join('\n'));
  assert.deepEqual(e, { total: 1000, it: 100, it7520: 60, it7530: 40, period: '12.2025' });
  assert.equal(parseProgramExpenses('{"message":"error"}'), null);
});

test('портал «Децентралізація»: перелік і картка громади (код КАТОТТГ, офіційний сайт)', () => {
  assert.deepEqual(parseListPage('<a href="/newgromada/12">A</a><a href="/newgromada/7">B</a><a href="/newgromada/12">A</a>'), [12, 7]);
  const card = `<div class='name'>\nКАТОТТГ:\n<span class='value'>UA48060350000011218</span>\n</div>
    <a target="_blank" class="name name-link" href="https://chornomorska.rada.today/">Офіційний сайт\n</a>`;
  assert.deepEqual(parseHromadaPage(card), { katottg: 'UA48060350000011218', url: 'https://chornomorska.rada.today/' });
  assert.equal(parseHromadaPage(card.replace('https://chornomorska.rada.today/', 'https://www.facebook.com/x')).url, null); // соцмережа — не сайт
  assert.equal(parseHromadaPage("<span class='value'>UA48060350000011218</span>").url, null);
});

test('перевірка сайту: розділи, адаптивність, свіжість, robots.txt і бал 0–9', () => {
  const now = new Date('2026-10-21T12:00:00Z');
  const html = `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
    <a href="/opendata">Відкриті дані</a><a href="/cnap">ЦНАП</a><a href="/docs">Рішення ради</a><a href="https://e-dem.ua/x">Електронні петиції</a>
    <p>Новина від 15.10.2026</p><p>Стара 01.01.2020</p><p>Майбутня 01.01.2030</p></body></html>`;
  const a = analyzeHtml(html, now);
  assert.deepEqual({ ...a, latest: a.latest.toISOString().slice(0, 10) },
    { viewport: true, open_data: true, cnap: true, documents: true, edem: true, latest: '2026-10-15' });
  assert.equal(latestDate('12 березня 2025 року', now).toISOString().slice(0, 10), '2025-03-12');
  assert.equal(robotsDisallowsRoot('User-agent: *\nDisallow: /'), true);
  assert.equal(robotsDisallowsRoot('User-agent: *\nDisallow: /admin'), false);
  assert.equal(robotsDisallowsRoot('User-agent: Googlebot\nDisallow: /'), false);
  const full = { reachable: true, https: true, gov_ua: true, viewport: true, fresh_days: 6, open_data: true, cnap: true, documents: true, edem: true };
  assert.equal(websiteScore(full), 9);
  assert.equal(websiteScore({ ...full, gov_ua: false, fresh_days: 400 }), 7);
  assert.equal(websiteScore({ reachable: false }), 0);
  assert.ok(Number.isNaN(websiteScore(null)));
});
