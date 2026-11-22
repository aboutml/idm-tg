// Анкета самооцінки для CDTO: генерація шаблону Excel і зчитування заповнених анкет.
import ExcelJS from 'exceljs';
import { num } from './csv.js';

const HEADER = ['Код', 'Субіндекс', 'Індикатор', 'Що вимірюється / шкала', 'Тип', 'Джерело даних', 'Значення',
  'Підтвердний документ / коментар'];
const SOURCE = { SA: 'Самооцінка', CS: 'Опитування мешканців' };

export async function writeTemplate(cfg, file, katottg = '', hromada = '') {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Анкета');
  ws.getCell('A1').value = 'Код КАТОТТГ громади:'; ws.getCell('B1').value = katottg;
  ws.getCell('A2').value = 'Назва громади:'; ws.getCell('B2').value = hromada;
  ws.getCell('A3').value = 'Звітний рік:';
  ['A1', 'A2', 'A3'].forEach(a => { ws.getCell(a).font = { bold: true }; });
  ws.addRow([]);
  const hdr = ws.addRow(HEADER);
  hdr.eachCell(c => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    c.alignment = { wrapText: true, vertical: 'middle' };
  });
  for (const ind of cfg.indicators) {
    if (ind.source === 'OD') continue; // рахується автоматично з відкритих даних
    const row = ws.addRow([ind.code, cfg.subindices[ind.subindex].name, ind.name, ind.definition, ind.type,
      SOURCE[ind.source], null, null]);
    const input = row.getCell(7);
    input.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
    if (ind.type === 'ordinal' || ind.type === 'binary') {
      const max = ind.type === 'binary' ? 1 : ind.scale_max;
      input.dataValidation = { type: 'whole', operator: 'between', formulae: [0, max], showErrorMessage: true,
        error: `Ціле число від 0 до ${max}` };
    } else if (ind.type === 'percent') {
      input.dataValidation = { type: 'decimal', operator: 'between', formulae: [0, 100], showErrorMessage: true,
        error: 'Відсоток від 0 до 100' };
    } else {
      input.dataValidation = { type: 'decimal', operator: 'greaterThanOrEqual', formulae: [0], showErrorMessage: true,
        error: "Невід'ємне число" };
    }
    row.eachCell(c => { c.alignment = { wrapText: true, vertical: 'top' }; });
  }
  [7, 26, 32, 60, 10, 18, 12, 30].forEach((w, k) => { ws.getColumn(k + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: hdr.number }];
  await wb.xlsx.writeFile(file);
}

const cellValue = v => (v && typeof v === 'object' && 'result' in v ? v.result : v);

/** Зчитує заповнені анкети: запис = громада, поля = коди індикаторів. */
export async function readFilled(files) {
  const out = [];
  for (const file of files) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = wb.getWorksheet('Анкета');
    const rec = {
      katottg: String(cellValue(ws.getCell('B1').value) ?? '').trim(),
      hromada: cellValue(ws.getCell('B2').value) ?? '',
      year: cellValue(ws.getCell('B3').value) ?? '',
    };
    let start = 0;
    ws.eachRow((row, n) => { if (!start && row.getCell(1).value === 'Код') start = n + 1; });
    for (let r = start; r <= ws.rowCount; r++) {
      const code = cellValue(ws.getRow(r).getCell(1).value);
      if (code) rec[code] = num(cellValue(ws.getRow(r).getCell(7).value));
    }
    if (!rec.katottg) throw new Error(`${file}: не вказано код КАТОТТГ`);
    out.push(rec);
  }
  return out;
}
