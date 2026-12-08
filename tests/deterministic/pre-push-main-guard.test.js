'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const repoRoot = path.resolve(__dirname, '..', '..');
const hookSource = path.join(repoRoot, '.githooks', 'pre-push');

function cleanGitEnv() {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
        if (/^GIT_/i.test(key)) {
            delete env[key];
        }
    }
    return env;
}

function runGit(args, cwd) {
    return execFileSync('git', args, {
        cwd,
        env: cleanGitEnv(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

function spawnGit(args, cwd) {
    return spawnSync('git', args, {
        cwd,
        env: cleanGitEnv(),
        encoding: 'utf8',
    });
}

function createFixture(t) {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-push-main-guard-'));
    t.after(() => {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    const bareDir = path.join(tmpRoot, 'remote.git');
    const workDir = path.join(tmpRoot, 'work');

    runGit(['init', '--bare', '--initial-branch=main', bareDir], tmpRoot);
    runGit(['config', 'receive.denyDeleteCurrent', 'ignore'], bareDir);

    runGit(['init', '--initial-branch=main', workDir], tmpRoot);
    runGit(['config', 'user.name', 'Test User'], workDir);
    runGit(['config', 'user.email', 'test@example.com'], workDir);
    runGit(['config', 'commit.gpgsign', 'false'], workDir);
    runGit(['config', 'core.autocrlf', 'false'], workDir);
    runGit(['remote', 'add', 'origin', bareDir], workDir);

    fs.mkdirSync(path.join(workDir, '.githooks'), { recursive: true });
    const hookDest = path.join(workDir, '.githooks', 'pre-push');
    fs.copyFileSync(hookSource, hookDest);
    fs.chmodSync(hookDest, 0o755);

    fs.mkdirSync(path.join(workDir, 'tests'), { recursive: true });
    fs.writeFileSync(
        path.join(workDir, 'tests', 'run-full-suite.mjs'),
        "process.stdout.write('STUB_FULL_SUITE_RAN\\n');\n",
        'utf8'
    );
    fs.writeFileSync(path.join(workDir, 'sample.user.js'), '// initial\n', 'utf8');

    runGit(['add', '.'], workDir);
    runGit(['commit', '-m', 'initial'], workDir);
    runGit(['push', '-u', 'origin', 'main'], workDir);
    runGit(['config', 'core.hooksPath', '.githooks'], workDir);

    return workDir;
}

function commitWatchedChange(workDir, content) {
    fs.writeFileSync(path.join(workDir, 'sample.user.js'), content, 'utf8');
    runGit(['add', 'sample.user.js'], workDir);
    runGit(['commit', '-m', 'update userscript'], workDir);
}

function writeFullSuitePass(workDir, treeHash) {
    const passPath = runGit(['rev-parse', '--git-path', 'full-suite-pass'], workDir).trim();
    fs.writeFileSync(path.resolve(workDir, passPath), treeHash, 'utf8');
}

test('named branch to refs/heads/main rejected', t => {
    const workDir = createFixture(t);
    runGit(['checkout', '-b', 'topic'], workDir);
    commitWatchedChange(workDir, '// topic\n');

    const r = spawnGit(['push', 'origin', 'topic:refs/heads/main'], workDir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /direct pushes to main are disabled/);
    assert.doesNotMatch(r.stdout + r.stderr, /STUB_FULL_SUITE_RAN/);
});

test('HEAD to refs/heads/main rejected', t => {
    const workDir = createFixture(t);
    commitWatchedChange(workDir, '// main direct\n');

    const r = spawnGit(['push', 'origin', 'HEAD:refs/heads/main'], workDir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /direct pushes to main are disabled/);
    assert.doesNotMatch(r.stdout + r.stderr, /STUB_FULL_SUITE_RAN/);
});

test('deletion of refs/heads/main rejected', t => {
    const workDir = createFixture(t);

    const r = spawnGit(['push', 'origin', ':refs/heads/main'], workDir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /direct pushes to main are disabled/);
});

test('batch push containing refs/heads/main rejected', t => {
    const workDir = createFixture(t);
    runGit(['checkout', '-b', 'feature'], workDir);
    commitWatchedChange(workDir, '// batch\n');

    const r = spawnGit(
        ['push', 'origin', 'feature:refs/heads/feature', 'HEAD:refs/heads/main'],
        workDir
    );
    assert.equal(r.status, 1);
    assert.match(r.stderr, /direct pushes to main are disabled/);
    assert.doesNotMatch(r.stdout + r.stderr, /STUB_FULL_SUITE_RAN/);
});

test('feature branch with matching full-suite-pass hash skips suite', t => {
    const workDir = createFixture(t);
    runGit(['checkout', '-b', 'feature'], workDir);
    commitWatchedChange(workDir, '// feature pass\n');
    const treeHash = runGit(['rev-parse', 'HEAD^{tree}'], workDir).trim();
    writeFullSuitePass(workDir, treeHash);

    const r = spawnGit(['push', 'origin', 'feature:refs/heads/feature'], workDir);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /full suite already passed on this exact tree/);
    assert.doesNotMatch(r.stdout + r.stderr, /STUB_FULL_SUITE_RAN/);
});

test('feature branch changing no userscript does not run suite', t => {
    const workDir = createFixture(t);
    runGit(['checkout', '-b', 'feature'], workDir);
    fs.mkdirSync(path.join(workDir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'adguard-personal.txt'), '! filter\n', 'utf8');
    fs.writeFileSync(path.join(workDir, 'tests', 'sample.test.js'), '// test\n', 'utf8');
    fs.writeFileSync(path.join(workDir, 'package.json'), '{}\n', 'utf8');
    fs.writeFileSync(path.join(workDir, '.github', 'workflows', 'ci.yml'), 'on: push\n', 'utf8');
    runGit(['add', '.'], workDir);
    runGit(['commit', '-m', 'non-userscript changes'], workDir);

    const r = spawnGit(['push', 'origin', 'feature:refs/heads/feature'], workDir);
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.stdout + r.stderr, /STUB_FULL_SUITE_RAN/);
});

test('feature branch with mismatched full-suite-pass hash does not skip suite', t => {
    const workDir = createFixture(t);
    runGit(['checkout', '-b', 'feature'], workDir);
    commitWatchedChange(workDir, '// feature mismatch\n');
    writeFullSuitePass(workDir, 'a'.repeat(40));

    const r = spawnGit(['push', 'origin', 'feature:refs/heads/feature'], workDir);
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.stdout, /not rerunning/);
    assert.doesNotMatch(r.stderr, /not rerunning/);
    assert.match(r.stdout + r.stderr, /STUB_FULL_SUITE_RAN/);
});
