// The contract's per-circuit domain tags, precomputed. MIP-0013 section 5.1
// fixes each tag's value, SHA-256 of the ASCII tag padded to 64 bytes; hashing
// that constant in circuit is not folded by the compiler and costs about 3,700
// rows per circuit, so the contract carries the values instead. They are
// generated from the same tag builders the recipes use, and
// test/account/domainTags.test.ts fails if the contract's block drifts.
//
//   node scripts/domainTags.ts           print the block
//   node scripts/domainTags.ts --write   splice it into contract/Account.compact

import { readFileSync, writeFileSync } from 'node:fs';
import { ACCOUNT_GATED_CIRCUITS, ARMS, type Arm, GRANT_OPERATIONS, LIFECYCLE_CIRCUITS, deviceAuthTag, dst, grantAuthTag } from '../src/index.ts';

export const CONTRACT_PATH = new URL('../contract/Account.compact', import.meta.url);
export const BEGIN = '// ── BEGIN generated domain tags (scripts/domainTags.ts) ──';
export const END = '// ── END generated domain tags ──';

type Tag = { readonly name: string; readonly tag: string };

const tags = (): readonly Tag[] =>
  ARMS.flatMap((arm: Arm) => [
    ...[...ACCOUNT_GATED_CIRCUITS, ...LIFECYCLE_CIRCUITS].map((circuit) => ({ name: `dst_auth_${arm}_${circuit}`, tag: deviceAuthTag(arm, circuit) })),
    ...GRANT_OPERATIONS.map((operation) => ({ name: `dst_grant_${arm}_${operation}`, tag: grantAuthTag(arm, operation) })),
  ]);

const circuitFor = ({ name, tag }: Tag): string =>
  [`// "${tag}"`, `pure circuit ${name}(): Bytes<32> {`, `  return [${[...dst(tag)].join(', ')}] as Bytes<32>;`, '}'].join('\n');

export const domainTagBlock = (): string => [BEGIN, ...tags().map(circuitFor), END].join('\n\n');

if (import.meta.main) {
  const block = domainTagBlock();
  if (!process.argv.includes('--write')) {
    console.log(block);
  } else {
    const source = readFileSync(CONTRACT_PATH, 'utf8');
    const start = source.indexOf(BEGIN);
    const end = source.indexOf(END);
    if (start < 0 || end < start) throw new Error('the contract has no generated domain-tag block to replace');
    writeFileSync(CONTRACT_PATH, source.slice(0, start) + block + source.slice(end + END.length));
  }
}
