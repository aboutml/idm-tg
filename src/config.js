// Завантаження паспорта індикаторів і параметрів моделі (config/*.yaml).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const CONFIG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config');
export const CAPACITY = ['ORG', 'TECH', 'COLLAB'];

export function loadConfig(indicatorsPath, modelPath) {
  const ind = YAML.parse(fs.readFileSync(indicatorsPath ?? path.join(CONFIG_DIR, 'indicators.yaml'), 'utf8'));
  const model = YAML.parse(fs.readFileSync(modelPath ?? path.join(CONFIG_DIR, 'model.yaml'), 'utf8'));
  const platformFile = path.join(CONFIG_DIR, 'platform.yaml');
  const platform = fs.existsSync(platformFile) ? YAML.parse(fs.readFileSync(platformFile, 'utf8')) : {};
  const indicators = ind.indicators.map(i => ({
    direction: 1, transform: 'none', weight: 1, goalposts: [0, 1], ...i,
  }));
  return {
    indicators,
    subindices: ind.subindices,
    context: ind.context ?? [],
    glossary: ind.glossary ?? {},
    platform,
    model,
    bySubindex: sub => indicators.filter(i => i.subindex === sub),
    // codes('OD') — показники скринінгового індексу; index: false — контекстні, до індексу не входять
    codes: source => indicators.filter(i => (!source || i.source === source) && (source !== 'OD' || i.index !== false)).map(i => i.code),
  };
}
