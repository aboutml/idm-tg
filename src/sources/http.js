// HTTP-клієнт із файловим кешем, повторами та обробкою обмеження частоти (429).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const USER_AGENT = 'idm-tg/0.1 (research; digital maturity index of Ukrainian hromadas)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function decode(bytes, charset = 'utf-8') {
  // OpenBudget позначає відповідь як windows-1251, але може віддавати UTF-8; коректний UTF-8 з кирилицею
  // практично не буває водночас осмисленим windows-1251, тому спершу пробуємо строгий UTF-8
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { /* не UTF-8 — кодування із заголовка */ }
  try {
    return new TextDecoder(charset.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes); // невідоме кодування
  }
}

export class CachedClient {
  constructor(cacheDir, { timeout = 60000, retries = 5 } = {}) {
    this.dir = path.join(cacheDir, 'http');
    fs.mkdirSync(this.dir, { recursive: true });
    this.timeout = timeout;
    this.retries = retries;
    this.stats = { retries: 0, r429: 0 };
  }

  file(url) {
    return path.join(this.dir, crypto.createHash('sha1').update(url).digest('hex') + '.txt');
  }

  async getText(url, useCache = true) {
    const f = this.file(url);
    if (useCache && fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
    let delay = 2000, lastErr;
    for (let attempt = 0; attempt < this.retries; attempt++) {
      try {
        const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(this.timeout) });
        if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { fatal: true });
        // OpenBudget віддає CSV у windows-1251; кодування беремо із заголовка Content-Type
        const charset = /charset=([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
        const body = decode(new Uint8Array(await res.arrayBuffer()), charset);
        if (useCache) fs.writeFileSync(f, body, 'utf8');
        return body;
      } catch (e) {
        lastErr = e;
        if (e.fatal) break;
        this.stats.retries++;
        if (e.message === 'HTTP 429') this.stats.r429++;
        await sleep(delay);
        delay *= 2;
      }
    }
    throw new Error(`Не вдалося отримати ${url}: ${lastErr?.message}`);
  }

  async getJson(url, useCache = true) {
    return JSON.parse(await this.getText(url, useCache));
  }
}

/** Виконує асинхронні завдання з обмеженою паралельністю, зберігаючи порядок результатів. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const k = next++;
      out[k] = await fn(items[k], k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
