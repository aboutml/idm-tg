#!/usr/bin/env node
import { main } from '../src/cli.js';

main().catch(e => {
  console.error(`Помилка: ${e.message}`);
  process.exitCode = 1;
});
