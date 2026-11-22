// Мінімальні читання/запис CSV (RFC 4180) без зовнішніх залежностей.
import fs from 'node:fs';
import path from 'node:path';

export function parseCsv(text, sep = ',') {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter(r => r.length > 1 || r[0] !== '');
  if (!nonEmpty.length) return [];
  const header = nonEmpty[0].map(h => h.replace(/^﻿/, '').trim());
  return nonEmpty.slice(1).map(r => Object.fromEntries(header.map((h, k) => [h, r[k] ?? ''])));
}

export function readCsv(file, sep = ',') {
  return parseCsv(fs.readFileSync(file, 'utf8'), sep);
}

function cell(v) {
  if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Таблиця (заголовок + рядки-масиви) як текст CSV з BOM, щоб Excel коректно відкривав кирилицю. */
export function csvText(header, rows) {
  return '\ufeff' + [header.map(cell).join(','), ...rows.map(r => r.map(cell).join(','))].join('\n') + '\n';
}

export function writeCsv(file, rows, columns) {
  const cols = columns ?? [...new Set(rows.flatMap(r => Object.keys(r)))];
  const text = [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n') + '\n';
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, '﻿' + text, 'utf8'); // BOM, щоб Excel коректно відкривав кирилицю
}

// Перетворення на число: '' / null / нечислове → NaN
export function num(v) {
  if (v === null || v === undefined || v === '') return NaN;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.').trim());
  return Number.isFinite(n) ? n : NaN;
}
