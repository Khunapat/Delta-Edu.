// scripts/setup.sh must never deploy over the Norse bot, which lives in the same
// Google Cloud account. The guard runs before anything touches gcloud.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, cpSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const script = readFileSync(join(root, 'scripts/setup.sh'), 'utf8');

/** A copy of the repo bits setup.sh reads; SETUP_GUARD_ONLY makes it stop right after the guard. */
function sandbox({ pkgName = 'delta-edu-bot', env = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'setup-'));
  mkdirSync(join(dir, 'scripts'));
  cpSync(join(root, 'scripts/setup.sh'), join(dir, 'scripts/setup.sh'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: pkgName }, null, 2));
  if (env) writeFileSync(join(dir, '.env'), env);
  return dir;
}
const run = (dir, extraEnv = {}) => spawnSync('bash', [join(dir, 'scripts/setup.sh')], {
  encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: dir, SETUP_GUARD_ONLY: '1', ...extraEnv },
});

test('setup: the default service is delta-edu-bot, never norse-bot', () => {
  assert.match(script, /SERVICE="\$\{SERVICE:-delta-edu-bot\}"/);
  assert.doesNotMatch(script, /SERVICE:-norse/);
  assert.match(script, /setenv BOT_NAME "Delta"/);
});

test('setup: SERVICE=norse-bot is refused before gcloud is touched', () => {
  const r = run(sandbox(), { SERVICE: 'norse-bot' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Norse bot/);
});

test('setup: refuses to run from the Norse folder or with the Norse .env', () => {
  let r = run(sandbox({ pkgName: 'norse-bot' }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not the Delta Edu bot/);
  r = run(sandbox({ env: 'BOT_NAME=Norse\n' }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Norse settings file/);
});

test('setup: in the Delta Edu folder the guard passes', () => {
  const r = run(sandbox({ env: 'BOT_NAME=Delta\n' }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /guard ok: delta-edu-bot/);
});

/** A fake gcloud that records calls: config project = khsquare (no billing), the Delta project has billing. */
function fakeGcloud(dir) {
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gcloud'), `#!/bin/bash
echo "$@" >> "${dir}/gcloud.log"
case "$*" in
  "config get-value project") echo khsquare ;;
  "config set project"*) ;;
  "projects describe 81596420680"*) echo delta-proj ;;
  "billing projects describe delta-proj"*) echo True ;;
  "billing projects describe"*) echo False ;;
esac
`, { mode: 0o755 });
  return bin;
}
const runProject = (dir, extra = {}, input = '') => spawnSync('bash', [join(dir, 'scripts/setup.sh')], {
  input, encoding: 'utf8', env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: dir, SETUP_STOP_AFTER: 'project', ...extra },
});

test('setup: a project number works, the project is remembered in .env, and a no-billing project stops the run', () => {
  const dir = sandbox({ env: 'BOT_NAME=Delta\n' });
  fakeGcloud(dir);
  let r = runProject(dir);
  assert.notEqual(r.status, 0, 'first run: the Cloud Shell project is never taken without asking');
  assert.match(r.stderr, /No project chosen/);
  r = runProject(dir, {}, 'yes\n');
  assert.notEqual(r.status, 0, 'yes = Cloud Shell on khsquare (no billing): stop, nothing created');
  assert.match(r.stderr, /Billing is OFF for project khsquare/);
  r = runProject(dir, { PROJECT: '81596420680' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /project ok: delta-proj/);
  assert.match(readFileSync(join(dir, '.env'), 'utf8'), /^GCP_PROJECT=delta-proj$/m);
  r = runProject(dir); // a new Cloud Shell window, still on khsquare
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /project ok: delta-proj/, 'the saved project wins');
});

test('setup: on the first run you can type the project number instead of yes', () => {
  const dir = sandbox({ env: 'BOT_NAME=Delta\n' });
  fakeGcloud(dir);
  const r = runProject(dir, {}, '81596420680\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /project ok: delta-proj/);
});
