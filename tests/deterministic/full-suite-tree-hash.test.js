const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The pre-commit hook runs this test with GIT_INDEX_FILE pointing at the real repository.
const { GIT_INDEX_FILE, GIT_DIR, GIT_WORK_TREE, ...env } = process.env;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

test('working tree hash covers tracked and untracked changes and leaves the real index alone', async () => {
  const { workingTreeHash } = await import('../full-suite-support.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-hash-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'new\n');
  const stagedBefore = git(dir, 'diff', '--cached', '--name-only');

  const hash = workingTreeHash(dir);

  assert.equal(git(dir, 'diff', '--cached', '--name-only'), stagedBefore);
  assert.equal(git(dir, 'status', '--porcelain').split('\n').sort().join('|'), '?? new.txt|M a.txt');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'second');
  assert.equal(hash, git(dir, 'rev-parse', 'HEAD^{tree}'));
});
