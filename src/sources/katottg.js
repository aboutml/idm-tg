// Кодифікатор адміністративно-територіальних одиниць (КАТОТТГ).
//
// Актуальний файл Мінрозвитку/Мінінфраструктури публікується як XLSX з датою в назві
// (mininfra.gov.ua → «Кодифікатор адміністративно-територіальних одиниць…»). Копія на data.gov.ua
// не оновлюється з 2021 р., тому файл завантажується вручну.
//
// Стовпці: «Перший рівень» … «Четвертий рівень», «Додатковий рівень», «Категорія об’єкта»,
// «Назва об’єкта». Категорія H — територіальна громада.
import ExcelJS from 'exceljs';

const text = v => (v === null || v === undefined ? '' : String(typeof v === 'object' && 'result' in v ? v.result : v).trim());

/** Усі рядки всіх аркушів книги як масиви текстових значень. */
export async function readSheets(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const rows = [];
  wb.eachSheet(ws => ws.eachRow({ includeEmpty: false }, row => {
    const vals = [];
    for (let c = 1; c <= row.cellCount; c++) vals.push(text(row.getCell(c).value));
    rows.push(vals);
  }));
  return rows;
}

export async function readCodifier(file) {
  const rows = await readSheets(file);
  const hdr = rows.findIndex(r => r.some(v => v.includes('Перший рівень')));
  if (hdr < 0) throw new Error(`${file}: не знайдено заголовок «Перший рівень»`);
  return rows.slice(hdr + 1)
    .filter(r => r[0])
    .map(r => ({ l1: r[0] ?? '', l2: r[1] ?? '', l3: r[2] ?? '', l4: r[3] ?? '', l5: r[4] ?? '', category: r[5] ?? '', name: r[6] ?? '' }));
}

/** Перелік громад: { katottg, hromada, oblast_code, oblast, raion }. */
export function hromadas(cod, oblast) {
  const oblasts = Object.fromEntries(cod.filter(r => r.category === 'O').map(r => [r.l1, r.name]));
  const raions = Object.fromEntries(cod.filter(r => r.category === 'P').map(r => [r.l2, r.name]));
  const seen = new Set();
  return cod
    .filter(r => r.category === 'H' && r.l3 && (!oblast || r.l1.startsWith(oblast)))
    .filter(r => !seen.has(r.l3) && seen.add(r.l3))
    .map(r => ({ katottg: r.l3, hromada: r.name, oblast_code: r.l1, oblast: oblasts[r.l1] ?? '', raion: raions[r.l2] ?? '' }));
}

/** Відповідність коду населеного пункту (рівень 4) коду громади (рівень 3). */
export function settlementToHromada(cod) {
  const m = {};
  for (const r of cod) if (r.l4) m[r.l4] = r.l3;
  for (const r of cod) if (r.category === 'H') m[r.l3] = r.l3;
  return m;
}
