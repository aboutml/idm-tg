// data.gov.ua (CKAN API) → індикатори C1 (обсяг відкритих даних) і C6 (дані про адмінпослуги).
//
// API порталу не віддає ЄДРПОУ організацій (перевірено на живому API в жовтні 2026), тому громади
// зіставляються з організаціями за назвою ради: «Вінницька міська рада» та підпорядковані органи
// («Департамент … Вінницької міської ради»). Однакові назви в різних областях розрізняються за
// полем «Регіон»; якщо його немає, а назва не унікальна, програма лише виводить кандидатів, яких
// можна вписати вручну в стовпець datagov_org таблиці відповідностей.
export const API = 'https://data.gov.ua/api/3/action';

const norm = s => String(s ?? '').toLowerCase().replace(/[’ʼ`ʹ]/g, "'").replace(/\s+/g, ' ').trim();
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function regionOf(org) {
  for (const e of org.extras ?? []) if (/регіон|region/i.test(String(e.key ?? ''))) return String(e.value ?? '').trim();
  return '';
}

export async function organizations(client, { page = 1000, log = console.log } = {}) {
  const rows = [];
  for (let offset = 0; ; offset += page) {
    const res = (await client.getJson(`${API}/organization_list?all_fields=true&include_extras=true&limit=${page}&offset=${offset}`)).result;
    if (!res?.length) break;
    for (const o of res) rows.push({ org_id: o.id, org_name: o.name, title: o.title ?? '', region: regionOf(o), package_count: o.package_count });
  }
  log(`  data.gov.ua: ${rows.length} організацій, з полем «Регіон»: ${rows.filter(r => r.region).length}`);
  return rows;
}

/** Шаблони назв: рада громади (називний відмінок) і підпорядковані органи (родовий). */
const TYPE_GEN = { 'міська': 'міської', 'селищна': 'селищної', 'сільська': 'сільської' };

/**
 * Якщо в назві вказано тип громади («Криворізька сільська»), шукаємо раду лише цього типу:
 * інакше сільська громада отримала б органи однойменної міської ради.
 */
export function councilPatterns(hromada, { open = false } = {}) {
  const [word, type] = norm(hromada).split(' ');
  if (!word || word.length < 4) return null;
  const gen = word.replace(/а$/, 'ої').replace(/я$/, 'ьої');
  const nom = TYPE_GEN[type] ? type : 'міська|селищна|сільська';
  const genType = TYPE_GEN[type] ?? 'міської|селищної|сільської';
  return {
    // open: після назви ради може йти уточнення («… міська рада Вінницької області»)
    council: new RegExp(`^${esc(word)} (${nom}) (рада|територіальна громада)${open ? '([ ,.(]|$)' : '$'}`),
    subordinate: new RegExp(`(^|[ «"(])${esc(gen)} (${genType}) (ради|територіальної громади)`),
  };
}

const regionMatches = (region, oblast) => {
  const stem = norm(oblast).split(' ')[0].slice(0, 5);
  return !stem || norm(region).includes(stem);
};

/**
 * Організації порталу, що належать громаді. Повертає { status, orgs, candidates }:
 *   auto      — знайдено раду та/або її органи (підтверджено регіоном або назва унікальна);
 *   none      — на порталі немає організацій із такою назвою ради;
 *   ambiguous — однойменні ради без поля «Регіон»; потрібне ручне datagov_org.
 */
export function matchHromada(orgs, hromada, oblast) {
  const p = councilPatterns(hromada);
  if (!p) return { status: 'ambiguous', orgs: [], candidates: [] };
  const hits = orgs.filter(o => p.council.test(norm(o.title)) || p.subordinate.test(norm(o.title)));
  const inRegion = hits.filter(o => o.region && regionMatches(o.region, oblast));
  const unknown = hits.filter(o => !o.region);
  if (!hits.length) return { status: 'none', orgs: [], candidates: [] };
  const isCouncil = o => p.council.test(norm(o.title));
  // назва унікальна, якщо на порталі одна така рада і немає однойменних організацій з інших областей
  const unique = hits.filter(isCouncil).length <= 1 && !hits.some(o => o.region && !regionMatches(o.region, oblast));
  const chosen = (unique ? [...inRegion, ...unknown] : inRegion).sort((a, b) => isCouncil(b) - isCouncil(a)); // рада першою
  const ids = chosen.map(o => o.org_name || o.org_id);
  if (!ids.length) return { status: unknown.length ? 'ambiguous' : 'none', orgs: [], candidates: unknown.map(o => `${o.org_name}: ${o.title}`) };
  return { status: 'auto', orgs: ids, candidates: unique ? [] : unknown.map(o => `${o.org_name}: ${o.title}`) };
}

export async function orgPackages(client, orgName) {
  const pkgs = [];
  for (let start = 0; ; start += 1000) {
    const res = (await client.getJson(`${API}/package_search?fq=organization:${encodeURIComponent(orgName)}&rows=1000&start=${start}`)).result;
    pkgs.push(...res.results);
    if (start + 1000 >= res.count) return pkgs;
  }
}

/** orgMap: katottg → список CKAN-імен організацій розпорядників громади. */
export async function indicators(client, orgMap, year) {
  const end = Date.UTC(year, 11, 31, 23, 59);
  const since = end - 365 * 24 * 3600 * 1000;
  const out = {};
  for (const [h, orgs] of Object.entries(orgMap)) {
    let fresh = 0, admin = 0;
    for (const org of orgs) {
      for (const p of await orgPackages(client, org)) {
        const raw = String(p.metadata_modified ?? '1970-01-01T00:00:00');
        const mod = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(raw) ? raw : raw + 'Z'); // CKAN віддає час UTC без зони
        if (mod >= since && mod <= end) {
          fresh++;
          const title = String(p.title ?? '').toLowerCase();
          if (title.includes('адміністративн') && title.includes('послуг')) admin = 1;
        }
      }
    }
    out[h] = { C1: fresh, C6: admin, datagov_orgs: orgs.length };
  }
  return out;
}
