// Where every party's proofs find their artefacts: this package's own build,
// or the directory a caller names with MIDNIGHT_ACCOUNT_ARTEFACTS_DIR, which
// must hold this package's build. The rule applies when the profile module
// loads, so each case loads it in a process of its own.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ACCOUNT_BUILD } from '../src/account.ts';

const PROFILE = fileURLToPath(new URL('../src/profile.ts', import.meta.url));
const MANIFEST = join('compiler', 'contract-manifest.json');

// The artefact directory the profile module settles on, or the error it refuses with.
const artefactsWith = (directory: string | undefined): Promise<{ readonly artefacts?: string; readonly refusal?: string }> => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.MIDNIGHT_ACCOUNT_ARTEFACTS_DIR;
  if (directory !== undefined) env.MIDNIGHT_ACCOUNT_ARTEFACTS_DIR = directory;
  const script = `import(${JSON.stringify(PROFILE)}).then((profile) => console.log(profile.ARTEFACTS), (error) => { console.error(error.message); process.exit(1); })`;
  return new Promise((resolve) => {
    execFile(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' }, (error, stdout, stderr) =>
      resolve(error === null ? { artefacts: stdout.trim() } : { refusal: stderr.trim() }),
    );
  });
};

describe('the proving artefacts', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'chain-artefacts-'));
  after(() => rmSync(scratch, { recursive: true, force: true }));

  // A directory holding a manifest and nothing else: the rule judges the
  // build by its manifest, and midnight-js checks each file against it as it reads it.
  const withManifest = (name: string, manifest: Buffer): string => {
    const directory = join(scratch, name);
    mkdirSync(join(directory, 'compiler'), { recursive: true });
    writeFileSync(join(directory, MANIFEST), manifest);
    return directory;
  };

  it("are this package's own build when no directory is named", async () => {
    assert.deepEqual(await artefactsWith(undefined), { artefacts: ACCOUNT_BUILD });
  });

  it("are the named directory when it holds this package's build", async () => {
    const directory = join(scratch, 'same-build');
    cpSync(join(ACCOUNT_BUILD, 'compiler'), join(directory, 'compiler'), { recursive: true });
    assert.deepEqual(await artefactsWith(directory), { artefacts: directory });
  });

  it('refuse a directory holding another build', async () => {
    const manifest = JSON.parse(readFileSync(join(ACCOUNT_BUILD, MANIFEST), 'utf8'));
    const other = withManifest('other-build', Buffer.from(JSON.stringify({ ...manifest, 'compiler-commit': '0'.repeat(40) })));
    assert.match((await artefactsWith(other)).refusal ?? '', /holds another build of the account than this package's/);
  });

  it('refuse a directory holding no manifest', async () => {
    const empty = join(scratch, 'empty');
    mkdirSync(empty);
    assert.match((await artefactsWith(empty)).refusal ?? '', /holds no compiler\/contract-manifest\.json/);
  });

  it('refuse a relative path', async () => {
    assert.match((await artefactsWith('managed/Account')).refusal ?? '', /must be an absolute path/);
  });
});
