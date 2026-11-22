// Публічні довідники OpenBudget (api.openbudget.gov.ua/items): Кодифікатор КАТОТТГ і довідник
// місцевих бюджетів. Довідник бюджетів містить для кожного бюджету код КАТОТТГ території, тому код
// бюджету громади знаходиться автоматично, без ручного пошуку на openbudget.gov.ua.
//
// Копія Кодифікатора в OpenBudget може відставати від файлу Мінрозвитку на кілька змін; для
// найточнішого переліку передайте XLSX Мінрозвитку (crosswalk --katottg-xlsx).
export const ITEMS = 'https://api.openbudget.gov.ua/items';

/** Кодифікатор у форматі readCodifier(): { l1, l2, l3, l4, l5, category, name }. */
export async function codifier(client) {
  const rows = await client.getJson(`${ITEMS}/KATOTTG`);
  return rows.map(r => ({
    l1: r.level1 ?? '', l2: r.level2 ?? '', l3: r.level3 ?? '', l4: r.level4 ?? '', l5: r.levelAdd ?? '',
    category: r.category ?? '', name: String(r.nameNp ?? '').replace(/\s+/g, ' ').trim(),
  }));
}

const TYPES = [['міськ', 'міська'], ['селищн', 'селищна'], ['сільськ', 'сільська']];

/** Тип громади з назви бюджету («Бюджет Вінницької міської територіальної громади» → «міська»). */
export function hromadaType(budgetName) {
  const s = String(budgetName ?? '').toLowerCase();
  return TYPES.find(([stem]) => s.includes(`${stem}ої територіальної громади`))?.[1] ?? '';
}

/**
 * Коди бюджетів громад: katottg громади → { budget_code, type, budget_name }.
 * Беремо записи, чий код КАТОТТГ збігається з кодом громади (рівень 3) і які діяли на кінець року;
 * якщо таких кілька, перевагу має запис без дати припинення.
 */
export function budgetCodes(budgets, hromadaCodes, year) {
  const end = `${year}-12-31`;
  const want = new Set(hromadaCodes);
  const out = {};
  for (const b of budgets) {
    if (!want.has(b.katottg) || !b.codebudg) continue;
    if (b.beginDate && b.beginDate > end) continue;
    if (b.endDate && b.endDate < end) continue;
    const prev = out[b.katottg];
    if (prev && !(prev.open === false && !b.endDate)) continue;
    out[b.katottg] = { budget_code: b.codebudg, type: hromadaType(b.namebudg), budget_name: b.namebudg ?? '', open: !b.endDate };
  }
  for (const v of Object.values(out)) delete v.open;
  return out;
}

export async function budgets(client) {
  return client.getJson(`${ITEMS}/BUDG`);
}
