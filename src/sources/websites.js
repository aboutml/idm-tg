// Офіційні вебсайти громад: адреси з порталу «Децентралізація» (decentralization.gov.ua, CC BY 4.0)
// і автоматична перевірка головної сторінки кожного сайту.
//
// Адреса береться лише з картки громади на порталі (посилання «Офіційний сайт») і зіставляється за кодом КАТОТТГ,
// тому громади без посилання лишаються порожніми — адреса не вгадується.
// Перевірка ввічлива: лише головна сторінка й robots.txt, низька паралельність, тайм-аути, зрозумілий User-Agent.
import { mapLimit } from './http.js';

export const PORTAL = 'https://decentralization.gov.ua';
const UA = 'idm-tg/0.1 (research; digital maturity index of Ukrainian hromadas; contact: NTU Dnipro Polytechnic)';
const KATOTTG_RE = /КАТОТТГ:\s*<span class='value'>\s*(UA\d{17})\s*<\/span>/;
const SITE_RE = /<a[^>]*class="name name-link"[^>]*href="([^"]+)"[^>]*>\s*Офіційний сайт/;

/** Ідентифікатори карток громад зі сторінки переліку порталу. */
export function parseListPage(html) {
  return [...new Set([...html.matchAll(/href="\/newgromada\/(\d+)"/g)].map(m => Number(m[1])))];
}

/** Код КАТОТТГ і адреса офіційного сайту з картки громади. */
export function parseHromadaPage(html) {
  const k = KATOTTG_RE.exec(html)?.[1] ?? null;
  let url = SITE_RE.exec(html)?.[1]?.trim() ?? null;
  if (url && !/^https?:\/\//i.test(url)) url = `http://${url.replace(/^\/+/, '')}`;
  if (url && /decentralization\.(gov\.)?ua|facebook\.com|t\.me\/|instagram\.com|youtube\.com/i.test(url)) url = null;
  return { katottg: k, url };
}

/** Адреси сайтів усіх громад з порталу: Map(КАТОТТГ → { url, portal_id }). Сторінки кешуються клієнтом. */
export async function portalSites(client, { log = console.log, workers = 2, pages } = {}) {
  const first = await client.getText(`${PORTAL}/newgromada`);
  const last = pages ?? Math.max(1, ...[...first.matchAll(/\?page=(\d+)/g)].map(m => Number(m[1])));
  const ids = new Set(parseListPage(first));
  await mapLimit(Array.from({ length: last - 1 }, (_, k) => k + 2), workers, async p => {
    for (const id of parseListPage(await client.getText(`${PORTAL}/newgromada?page=${p}`))) ids.add(id);
  });
  log(`  портал «Децентралізація»: ${ids.size} карток громад на ${last} сторінках`);
  const out = new Map();
  let done = 0;
  await mapLimit([...ids], workers, async id => {
    try {
      const { katottg, url } = parseHromadaPage(await client.getText(`${PORTAL}/newgromada/${id}`));
      if (katottg) out.set(katottg, { url, portal_id: id });
    } catch (e) { log(`  картка ${id}: ${e.message}`); }
    if (++done % 200 === 0) log(`  картки: ${done} з ${ids.size}`);
  });
  return out;
}

/** Найсвіжіша дата у тексті сторінки (дд.мм.рррр або «12 березня 2025»), не пізніше за now. */
const MONTHS = { січ: 1, лют: 2, бер: 3, квіт: 4, трав: 5, черв: 6, лип: 7, серп: 8, верес: 9, жовт: 10, листоп: 11, груд: 12 };
export function latestDate(text, now = new Date()) {
  const dates = [];
  for (const m of text.matchAll(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/g)) dates.push(new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])));
  for (const m of text.matchAll(/\b(\d{1,2})\s+(січ|лют|бер|квіт|трав|черв|лип|серп|верес|жовт|листоп|груд)[а-яіїє]*\s+(20\d{2})/gi)) {
    dates.push(new Date(Date.UTC(+m[3], MONTHS[m[2].toLowerCase()] - 1, +m[1])));
  }
  const ok = dates.filter(d => !Number.isNaN(+d) && d <= now && d.getUTCFullYear() >= 2015);
  return ok.length ? new Date(Math.max(...ok)) : null;
}

const SECTIONS = {
  open_data: /відкрит\w*\s+дан|open\s*-?data|data\.gov\.ua/i,
  cnap: /цнап|адміністративн\w*\s+послуг|центр\w*\s+надання/i,
  documents: /рішення\s+(ради|сесі)|нормативн\w*\s+акт|документи|регуляторн/i,
  edem: /петиці|громадськ\w*\s+бюджет|бюджет\w*\s+участі|e-dem|консультаці\w*\s+з\s+громадськ/i,
};

/** Аналіз HTML головної сторінки: адаптивність, розділи, найсвіжіша дата. */
export function analyzeHtml(html, now = new Date()) {
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ');
  const links = [...text.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map(m => `${m[0].match(/href="([^"]*)"/i)?.[1] ?? ''} ${m[1].replace(/<[^>]+>/g, ' ')}`).join(' \n ');
  const plain = text.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const out = { viewport: /<meta[^>]+name=["']viewport["'][^>]*width=device-width/i.test(html) };
  for (const [k, re] of Object.entries(SECTIONS)) out[k] = re.test(links);
  out.latest = latestDate(plain, now);
  return out;
}

/** robots.txt: чи заборонено обхід кореня сайту для всіх агентів. */
export function robotsDisallowsRoot(txt) {
  let applies = false, dis = false;
  for (const raw of String(txt).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const [k, ...v] = line.split(':'); const val = v.join(':').trim();
    if (/^user-agent$/i.test(k)) applies = val === '*' || /idm-tg/i.test(val);
    else if (applies && /^disallow$/i.test(k) && val === '/') dis = true;
  }
  return dis;
}

async function get(url, timeout) {
  return fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
}

/**
 * Перевірка сайту: доступність, HTTPS із чинним сертифікатом, домен gov.ua, адаптивність, свіжість, розділи.
 * Бал T6 — сума 9 ознак (0–9).
 */
export async function auditSite(url, { timeout = 20000, now = new Date() } = {}) {
  const r = { url, final_url: null, status: null, reachable: false, https: false, gov_ua: false, viewport: false, fresh_days: null,
    open_data: false, cnap: false, documents: false, edem: false, robots_blocked: false, error: null };
  const host = (() => { try { return new URL(url).host; } catch { return null; } })();
  if (!host) { r.error = 'некоректна адреса'; return r; }
  for (const scheme of ['https', 'http']) {
    try {
      const robots = await get(`${scheme}://${host}/robots.txt`, 8000).then(x => (x.ok ? x.text() : '')).catch(() => '');
      if (robots && robotsDisallowsRoot(robots)) { r.robots_blocked = true; r.error = 'robots.txt забороняє обхід'; return r; }
      const res = await get(`${scheme}://${host}/`, timeout);
      r.status = res.status;
      r.final_url = res.url;
      r.reachable = res.status < 400;
      const fin = new URL(res.url);
      r.https = fin.protocol === 'https:';
      r.gov_ua = /\.gov\.ua$/i.test(fin.hostname);
      if (r.reachable) {
        const html = (await res.text()).slice(0, 3_000_000);
        const a = analyzeHtml(html, now);
        const lm = res.headers.get('last-modified');
        const latest = [a.latest, lm ? new Date(lm) : null].filter(d => d && !Number.isNaN(+d) && d <= now).sort((x, y) => y - x)[0];
        Object.assign(r, { viewport: a.viewport, open_data: a.open_data, cnap: a.cnap, documents: a.documents, edem: a.edem,
          fresh_days: latest ? Math.round((now - latest) / 86400000) : null });
      }
      r.error = null;
      return r;
    } catch (e) {
      r.error = String(e.cause?.code || e.name || e.message);
      // недійсний сертифікат або HTTPS недоступний — пробуємо HTTP
    }
  }
  return r;
}

/** Бал вебсайту 0–9: доступний, HTTPS, gov.ua, адаптивний, оновлювався за 30 днів, 4 розділи. */
export function websiteScore(a) {
  if (!a) return NaN;
  if (!a.reachable) return 0;
  return [a.reachable, a.https, a.gov_ua, a.viewport, a.fresh_days !== null && a.fresh_days <= 30, a.open_data, a.cnap, a.documents, a.edem]
    .filter(Boolean).length;
}

export async function auditSites(sites, { workers = 6, log = console.log, now = new Date() } = {}) {
  let done = 0;
  return mapLimit(sites, workers, async s => {
    const a = s.url ? await auditSite(s.url, { now }) : null;
    if (++done % 100 === 0) log(`  перевірено сайтів: ${done} з ${sites.length}`);
    return { ...s, audit: a };
  });
}
