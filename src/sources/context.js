// Контекстні змінні: статус території (бойові дії / окупація) та доходи бюджету.
import { parseCsv } from '../csv.js';
import { execFileSync } from 'node:child_process';
import { readSheets } from './katottg.js';

export const OPENBUDGET = 'https://api.openbudget.gov.ua/api/public/localBudgetData';
const DATE_RE = /^(\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})/;

/** Шкала статусу території (X_WAR). */
export const WAR_LEVELS = { 0: 'тил', 1: 'можливі бойові дії', 2: 'активні бойові дії', 3: 'тимчасово окупована' };

/** Статус території з тексту рядка Переліку: 3 — окупація, 2 — активні бойові дії, 1 — можливі бойові дії, 0 — інше. */
export function warSeverity(text) {
  const t = text.toLowerCase();
  if (t.includes('окупован')) return 3;
  if (t.includes('активн')) return 2;
  if (t.includes('можлив') || t.includes('бойов')) return 1;
  return 0;
}

/**
 * X_WAR з Переліку територій, на яких ведуться (велися) бойові дії або тимчасово окупованих
 * (наказ Мінрозвитку № 376 від 28.02.2025; з 05.06.2026 — зведена таблиця з 9 граф, наказ № 987).
 * Парсер шукає в рядку код КАТОТТГ (UA…), тип території та дати: рядок із датою завершення
 * (дві дати — початок і кінець) означає, що статус уже знято, і не враховується.
 * Для громади береться найвищий чинний статус серед її населених пунктів.
 * Повертає { КАТОТТГ громади: 0–3 }.
 */
export async function warStatus(files, settlementMap) {
  const status = {};
  for (const f of files) {
    const rows = /\.docx$/i.test(f) ? docxRows(f) : await readSheets(f);
    for (const vals of rows) applyWarRow(vals, settlementMap, status);
  }
  return status;
}

const xmlText = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Рядки таблиць документа Word (.docx): текст кожної клітинки. Додатки до наказу на zakon.rada.gov.ua — у форматі DOCX. */
export function docxRows(file) {
  const xml = execFileSync('unzip', ['-p', file, 'word/document.xml'], { maxBuffer: 512 * 1024 * 1024 }).toString('utf8');
  return docxXmlRows(xml);
}

export function docxXmlRows(xml) {
  return [...xml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(([tr]) => [...tr.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)]
    .map(([tc]) => xmlText([...tc.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join('')).replace(/\s+/g, ' ').trim()));
}

export function applyWarRow(vals, settlementMap, status) {
  const cells = vals.map(v => String(v ?? '').trim()).filter(Boolean);
  const codes = cells.filter(v => /^UA\d{17}$/.test(v));
  if (!codes.length) return;
  const sev = warSeverity(cells.join(' '));
  if (!sev) return;
  if (cells.filter(v => DATE_RE.test(v)).length >= 2) return;
  const h = settlementMap[codes.at(-1)];
  if (h) status[h] = Math.max(status[h] ?? 0, sev);
}

/** Сума лише «листових» кодів класифікації, щоб не рахувати проміжні підсумки двічі. */
export function leafSum(rows, codeCol, amtCol) {
  const trimmed = rows.map(r => String(r[codeCol]).trim().replace(/0+$/, ''));
  return rows.reduce((s, r, k) => {
    const isLeaf = !trimmed.some(o => o !== trimmed[k] && o.startsWith(trimmed[k]));
    const v = Number(String(r[amtCol]).replace(',', '.'));
    return isLeaf && Number.isFinite(v) ? s + v : s;
  }, 0);
}

/**
 * Фактичні доходи бюджету ТГ за рік (усі фонди) з OpenBudget. Перевіряйте вибірково вручну.
 * FUND_TYP: C — загальний фонд, S — спеціальний, T — разом; якщо є рядки T, беремо лише їх,
 * інакше сума фондів рахувалася б двічі.
 */
export async function revenues(client, budgetCode, year) {
  const text = await client.getText(`${OPENBUDGET}?budgetCode=${budgetCode}&budgetItem=INCOMES&period=MONTH&year=${year}`);
  let rows = parseCsv(text, ';');
  if (!rows.length || !('FAKT_AMT' in rows[0])) return NaN;
  if (rows.some(r => r.FUND_TYP === 'T')) rows = rows.filter(r => r.FUND_TYP === 'T');
  const key = p => { const [m, y] = String(p).split('.').map(Number); return y * 100 + m; };
  const last = Math.max(...rows.map(r => key(r.REP_PERIOD)));
  return leafSum(rows.filter(r => key(r.REP_PERIOD) === last), 'COD_INCO', 'FAKT_AMT');
}

/** Програми ТПКВКМБ, що належать до інформатизації: 7520 — Національна програма інформатизації; 7530 — інші заходи у сфері зв'язку, телекомунікації та інформатики. */
export const IT_PROGRAMS = ['7520', '7530'];

/**
 * Видатки бюджету ТГ на інформатизацію за рік (OpenBudget, програмна класифікація): касові видатки (FAKT_AMT)
 * за останній звітний місяць, лише підсумкові рядки програм (економічний код 0000), разом за фондами (T), якщо є.
 * Повертає { total, it, it7520, it7530, period } або null, якщо даних немає.
 */
export function parseProgramExpenses(text) {
  let rows = parseCsv(text, ';');
  if (!rows.length || !('FAKT_AMT' in rows[0]) || !('COD_CONS_MB_PK' in rows[0])) return null;
  rows = rows.filter(r => String(r.COD_CONS_EK).trim() === '0000' || !String(r.COD_CONS_EK ?? '').trim());
  if (rows.some(r => r.FUND_TYP === 'T')) rows = rows.filter(r => r.FUND_TYP === 'T');
  if (!rows.length) return null;
  const key = p => { const [m, y] = String(p).split('.').map(Number); return y * 100 + m; };
  const lastKey = Math.max(...rows.map(r => key(r.REP_PERIOD)));
  const last = rows.filter(r => key(r.REP_PERIOD) === lastKey);
  const amt = r => { const v = Number(String(r.FAKT_AMT).replace(',', '.')); return Number.isFinite(v) ? v : 0; };
  const prog = r => String(r.COD_CONS_MB_PK).trim().slice(-4);
  const sum = f => last.filter(f).reduce((s, r) => s + amt(r), 0);
  return {
    total: sum(() => true), it: sum(r => IT_PROGRAMS.includes(prog(r))),
    it7520: sum(r => prog(r) === '7520'), it7530: sum(r => prog(r) === '7530'),
    period: last[0].REP_PERIOD,
  };
}

export async function programExpenses(client, budgetCode, year) {
  return parseProgramExpenses(await client.getText(`${OPENBUDGET}?budgetCode=${budgetCode}&budgetItem=EXPENSES&classificationType=PROGRAM&period=MONTH&year=${year}`));
}
