// Copies each compiled build's JavaScript and compactc's manifest beside the
// built package (dist/managed/Account for the release candidates' runtime,
// dist/managed/AccountStagenet for stagenet's), where the built src/ imports
// them from, without the proving keys and ZKIR, which clients fetch.

import { cpSync, mkdirSync } from 'node:fs';

for (const build of ['Account', 'AccountStagenet']) {
  const FROM = new URL(`../managed/${build}/`, import.meta.url);
  const TO = new URL(`../dist/managed/${build}/`, import.meta.url);
  mkdirSync(TO, { recursive: true });
  for (const directory of ['contract', 'compiler']) cpSync(new URL(`${directory}/`, FROM), new URL(`${directory}/`, TO), { recursive: true });
  console.log(`copied the compiled contract (contract/, compiler/) into dist/managed/${build}`);
}
