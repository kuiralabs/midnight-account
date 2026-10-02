// Copies the compiled contract's JavaScript and compactc's manifest beside
// the built package (dist/managed/Account), where the built src/ imports
// them from, without the proving keys and ZKIR, which clients fetch.

import { cpSync, mkdirSync } from 'node:fs';

const FROM = new URL('../managed/Account/', import.meta.url);
const TO = new URL('../dist/managed/Account/', import.meta.url);

mkdirSync(TO, { recursive: true });
for (const directory of ['contract', 'compiler']) cpSync(new URL(`${directory}/`, FROM), new URL(`${directory}/`, TO), { recursive: true });
console.log('copied the compiled contract (contract/, compiler/) into dist/managed/Account');
