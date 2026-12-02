// scripts/setup.sh must never deploy over the Norse bot, which lives in the same
// Google Cloud account. The guard runs before anything touches gcloud.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, never URL.pathname: that one is "/C:/…" on Windows and percent-encoded everywhere.
const root = fileURLToPath(new URL('..', import.meta.url));
// Read as LF whatever the checkout: bash can't run a CRLF script.
const script = readFileSync(join(root, 'scripts/setup.sh'), 'utf8').replace(/\r\n/g, '\n');
const WIN = process.platform === 'win32';
/** A path bash can open: forward slashes on Windows (Git Bash), unchanged elsewhere. */
const sh = (p) => (WIN ? p.replace(/\\/g, '/') : p);

/**
 * Windows only: is there a bash that can run a script by its Windows path (Git Bash)? WSL's
 * bash.exe can't open such paths, so it counts as none. Linux and macOS never skip: a missing
 * bash must fail there.
 */
function bashOnWindows() {
  try {
    const dir = mkdtempSync(join(tmpdir(), 'bash-'));
    writeFileSync(join(dir, 'probe.sh'), '#!/bin/bash\necho probe-ok\n');
    return /probe-ok/.test(spawnSync('bash', [sh(join(dir, 'probe.sh'))], { encoding: 'utf8' }).stdout || '');
  } catch { return false; }
}
const NO_BASH = WIN && !bashOnWindows();
/** A test that runs setup.sh with bash; without bash on Windows it is skipped, and its name says so. */
const bashTest = (name, fn) => (NO_BASH ? test(`${name} (skipped: no bash on this Windows machine)`, { skip: true }, fn) : test(name, fn));

/** A copy of the repo bits setup.sh reads; SETUP_GUARD_ONLY makes it stop right after the guard. */
function sandbox({ pkgName = 'delta-edu-bot', env = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'setup-'));
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, 'scripts/setup.sh'), script, { mode: 0o755 });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: pkgName }, null, 2));
  if (env) writeFileSync(join(dir, '.env'), env);
  return dir;
}
// The guard-only runs stop before gcloud, so on Windows the real PATH (to find bash) is safe.
const guardEnv = (dir) => (WIN ? { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: sh(dir) } : { PATH: '/usr/bin:/bin', HOME: dir });
const run = (dir, extraEnv = {}) => spawnSync('bash', [sh(join(dir, 'scripts/setup.sh'))], {
  encoding: 'utf8', env: { ...guardEnv(dir), SETUP_GUARD_ONLY: '1', ...extraEnv },
});

test('setup: the default service is delta-edu-bot, never norse-bot', () => {
  assert.match(script, /SERVICE="\$\{SERVICE:-delta-edu-bot\}"/);
  assert.doesNotMatch(script, /SERVICE:-norse/);
  assert.match(script, /setenv BOT_NAME "Delta"/);
});

bashTest('setup: SERVICE=norse-bot is refused before gcloud is touched', () => {
  const r = run(sandbox(), { SERVICE: 'norse-bot' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Norse bot/);
});

bashTest('setup: refuses to run from the Norse folder or with the Norse .env', () => {
  let r = run(sandbox({ pkgName: 'norse-bot' }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not the Delta Edu bot/);
  r = run(sandbox({ env: 'BOT_NAME=Norse\n' }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Norse settings file/);
});

bashTest('setup: in the Delta Edu folder the guard passes', () => {
  const r = run(sandbox({ env: 'BOT_NAME=Delta\n' }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /guard ok: delta-edu-bot/);
});

/** A fake gcloud that records calls: config project = khsquare (no billing), the Delta project has billing. */
function fakeGcloud(dir) {
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gcloud'), `#!/bin/bash
echo "$@" >> "${sh(dir)}/gcloud.log"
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
const runProject = (dir, extra = {}, input = '') => spawnSync('bash', [sh(join(dir, 'scripts/setup.sh'))], {
  input, encoding: 'utf8',
  env: { PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`, ...(WIN ? { SystemRoot: process.env.SystemRoot } : {}), HOME: sh(dir), SETUP_STOP_AFTER: 'project', ...extra },
});

bashTest('setup: a project number works, the project is remembered in .env, and a no-billing project stops the run', () => {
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

bashTest('setup: on the first run you can type the project number instead of yes', () => {
  const dir = sandbox({ env: 'BOT_NAME=Delta\n' });
  fakeGcloud(dir);
  const r = runProject(dir, {}, '81596420680\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /project ok: delta-proj/);
});

test('repo: .gitattributes keeps text files LF in every checkout (and images binary)', () => {
  const attrs = readFileSync(join(root, '.gitattributes'), 'utf8');
  assert.match(attrs, /^\* text=auto eol=lf$/m);
  assert.match(attrs, /^\*\.sh text eol=lf$/m);
  assert.match(attrs, /^\*\.png binary$/m);
  assert.doesNotMatch(attrs, /\.svg/, 'the logo SVG is read as text by the page and the tests');
});
