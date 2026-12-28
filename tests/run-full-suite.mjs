#!/usr/bin/env node
/**
 * Full regression gate. Every change to a userscript must pass this whole run
 * before it is pushed or reported done; the pre-push hook in .githooks runs it
 * automatically.
 *
 * Steps (all run; failures are collected and reported together):
 *   1. Header of every changed userscript: right start, fields and update
 *      addresses, and a higher version than in --base. A script that fails is
 *      not installed anywhere.
 *   2. Deterministic suite (every tests/deterministic/*.test.js).
 *   3. iphone-safari-toolkit unit suite (the live iPhone harness itself).
 *   4. Install every changed userscript into Violentmonkey in Opera Neon (served
 *      unmodified from this working tree), verify the installed version, and
 *      update every other script there that is older than on main.
 *   5. Deploy every changed userscript into Macaque on the iPhone.
 *   6. Live Neon suite (tests/live/google-smoke.mjs).
 *   7. Live iPhone Safari suite (iphone-safari-toolkit tests/ios/google_regression.py).
 *   Steps 6 and 7 run only when the change touches Google: a changed file whose
 *   path contains "google", or an added/removed adguard-personal.txt line that
 *   contains "google" (case-insensitive). Otherwise each is reported as SKIP.
 *   8. Live checks of Instacart and of Walmart, in Neon and on the iPhone
 *      (tests/live/site-check.mjs), each only when its script changed.
 *
 * Changed userscripts are the *.user.js files that differ from --base
 * (default origin/main), including uncommitted and untracked ones.
 * A fully passing run records the working-tree hash in the git path
 * full-suite-pass; the pre-push hook skips the suite when it equals the pushed tree.
 * Environment: IPHONE_TOOLKIT (default iphone-safari-toolkit beside the main checkout), PYTHON
 * (default the toolkit's own .venv), NEON_DEBUG_HOST (default http://127.0.0.1:9223).
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { iphone, python, toolkit } from './live/iphone.mjs';
import { checkSites, PAGES, resultLine, SCRIPTS } from './live/site-check.mjs';
import { runScriptBatch } from './live/suite-runner.mjs';
import { git, headerProblems, readScript, repo, userscriptsAt } from './live/userscripts.mjs';
import { installScript, olderThanMain } from './live/violentmonkey.mjs';

/** Git tree hash of the working tree (tracked, modified and untracked-not-ignored files), via a temporary index. */
function workingTreeHash(cwd) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tree-hash-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  try {
    git('read-tree', 'HEAD');
    git('add', '-A');
    return git('write-tree');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** True when a changed path or an added/removed filter-list line mentions google. */
function touchesGoogle(changedPaths, filterListDiff) {
  return changedPaths.some(file => /google/i.test(file)) ||
    filterListDiff.split(/\r?\n/).some(line =>
      /^[+-]/.test(line) && !/^(\+\+\+|---)/.test(line) && /google/i.test(line));
}

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
// A commit, not a name: installing into Neon fetches main, which can move origin/main.
const base = git('rev-parse', flag('--base') || 'origin/main');

function run(command, commandArgs, { cwd = repo, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd,
      env: { ...process.env, USERSCRIPT_REPO: repo },
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let output = '';
    if (capture) {
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
    }
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
  });
}

async function mustRun(command, commandArgs, options) {
  const { code, output } = await run(command, commandArgs, options);
  if (code !== 0) throw new Error(`${command} ${commandArgs.join(' ')} exited ${code}`);
  return output;
}

const results = [];
async function step(name, task, { skip = null } = {}) {
  console.log(`\n=== ${name} ===`);
  if (skip) {
    results.push({ name, status: 'skip', detail: skip });
    console.log(`SKIP ${name} (${skip})`);
    return;
  }
  try {
    const detail = await task();
    results.push({ name, status: 'pass', detail });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, status: 'fail', detail: error.message });
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

async function changedUserscripts() {
  const diff = await mustRun('git', ['diff', '--name-only', base], { capture: true });
  const untracked = await mustRun('git', ['ls-files', '--others', '--exclude-standard'], { capture: true });
  const files = new Set(`${diff}\n${untracked}`.split(/\r?\n/).map(line => line.trim())
    .filter(file => /^[^/]+\.user\.js$/.test(file)));
  return [...files].sort();
}

const changed = await changedUserscripts();
console.log(`Changed userscripts vs ${base}: ${changed.join(', ') || 'none'}`);

const sound = []; // The changed scripts whose header is right; no other is installed anywhere.
await step('Headers of changed userscripts', () => runScriptBatch(changed.map(file => ({ file })), async ({ file }) => {
  const script = await readScript(file);
  const problems = headerProblems(script, userscriptsAt(base).includes(file) ? await readScript(file, base) : undefined);
  if (problems.length) throw new Error(problems.join('; '));
  sound.push(script);
  return `${file}: ${script.version}`;
}));

await step('Deterministic suite', () => mustRun(process.execPath,
  ['--test', '--test-reporter=spec', 'tests/deterministic/*.test.js']));

await step('iPhone toolkit unit suite', () => mustRun(python,
  ['-m', 'unittest', 'discover', '-s', 'tests/ios', '-p', 'test_*.py'], { cwd: toolkit }));

await step('Install changed userscripts into Neon (Violentmonkey)', async () =>
  runScriptBatch([...sound, ...await olderThanMain(sound.map(script => script.name))], script => installScript(script)));

await step('Deploy changed userscripts into Macaque (iPhone)', () => runScriptBatch(sound, async script => {
  iphone('deploy', script.file);
  return `${script.file}: ${script.version} deployed`;
}));

const changedPaths = (await mustRun('git', ['diff', '--name-only', base], { capture: true }))
  .concat('\n', await mustRun('git', ['ls-files', '--others', '--exclude-standard'], { capture: true }))
  .split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const filterListDiff = await mustRun('git', ['diff', base, '--', 'adguard-personal.txt'], { capture: true });
const googleSkip = touchesGoogle(changedPaths, filterListDiff) ? null : 'change does not touch Google';

await step('Live Neon suite', () => mustRun(process.execPath, ['tests/live/google-smoke.mjs']), { skip: googleSkip });

await step('Live iPhone Safari suite', () => mustRun(python, ['tests/ios/google_regression.py'], { cwd: toolkit }), { skip: googleSkip });

for (const [site, file] of Object.entries(SCRIPTS)) {
  await step(`Live ${site} check`, async () => {
    const pages = await checkSites(PAGES.filter(page => page.site === site));
    const lines = pages.map(resultLine);
    if (pages.some(({ status }) => status !== 'PASS')) throw new Error(lines.join('\n'));
    return lines;
  }, { skip: changed.includes(file) ? null : `${file} did not change` });
}

const ok = results.every(result => result.status !== 'fail');
console.log('\n=== Full suite summary ===');
for (const result of results) {
  console.log(`${result.status.toUpperCase().padEnd(4)} ${result.name}${Array.isArray(result.detail) && result.detail.length ? `\n       ${result.detail.join('\n       ')}` : ''}${result.status === 'fail' ? `\n       ${result.detail}` : ''}${result.status === 'skip' ? ` (${result.detail})` : ''}`);
}
console.log(ok ? 'FULL SUITE PASSED' : 'FULL SUITE FAILED');
const passFile = path.resolve(repo, git('rev-parse', '--git-path', 'full-suite-pass'));
if (ok) await writeFile(passFile, workingTreeHash(repo));
else await rm(passFile, { force: true });
process.exitCode = ok ? 0 : 1;
