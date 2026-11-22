// Відновлення актуальних адрес сайтів громад, коли посилання на порталі «Децентралізація» не працює.
// Кандидати — типові домени gov.ua з транслітерованої назви; адреса приймається, лише якщо заголовок або
// текст головної сторінки містить назву громади (кирилицею). Інакше лишається порожньою.
import dns from 'node:dns/promises';

// Транслітерація за постановою КМУ № 55 (2010)
const MAP = { а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia', "'": '', '’': '', 'ʼ': '' };
const START = { є: 'ye', ї: 'yi', й: 'y', ю: 'yu', я: 'ya' };
export function translit(word) {
  return [...word.toLowerCase()].map((c, i) => (i === 0 && START[c]) || MAP[c] || (/[a-z0-9-]/.test(c) ? c : '')).join('').replace(/zgh/g, 'zgh');
}

/** Домени-кандидати для громади «Литинська селищна»: lytynska-gromada.gov.ua, lytynska-rada.gov.ua, lytyn-rada.gov.ua … */
export function candidates(hromada) {
  const first = String(hromada).trim().split(/\s+/)[0].replace(/[’ʼ']/g, '');
  const full = translit(first), stem = translit(first.replace(/(ська|зька)$/, '').replace(/цька$/, 'ц'));
  const alt = full.replace(/-/g, '');
  return [...new Set([`${full}-gromada.gov.ua`, `${full}-rada.gov.ua`, `${stem}-rada.gov.ua`, `${full}-otg.gov.ua`, `${full}-tg.gov.ua`, `${full}.gov.ua`, `${alt}-gromada.gov.ua`])];
}

/** Чи згадує сторінка назву громади («Литинськ…»). */
export function pageMentions(html, hromada) {
  const stem = String(hromada).trim().split(/\s+/)[0].replace(/(ська|цька|зька|ка)$/, '').toLowerCase();
  return stem.length >= 3 && html.toLowerCase().replace(/[’ʼ']/g, '').includes(stem.replace(/[’ʼ']/g, ''));
}

export async function recoverSite(hromada, { timeout = 15000, ua } = {}) {
  for (const host of candidates(hromada)) {
    try { await dns.lookup(host); } catch { continue; }
    try {
      const res = await fetch(`https://${host}/`, { headers: { 'User-Agent': ua }, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
      if (res.status >= 400) continue;
      const html = (await res.text()).slice(0, 400000);
      const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
      if (pageMentions(title, hromada) || pageMentions(html.slice(0, 60000), hromada)) return `https://${host}/`;
    } catch { /* недоступний кандидат */ }
  }
  return null;
}
