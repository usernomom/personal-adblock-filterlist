/** Safari on the iPhone, through the iphone-safari-toolkit's iphone.py. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { git, repo } from './userscripts.mjs';

// The main checkout's parent holds the toolkit, also when this runs inside .worktrees/<name>.
const mainCheckout = path.dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir'));
export const toolkit = path.resolve(process.env.IPHONE_TOOLKIT || path.join(mainCheckout, '..', 'iphone-safari-toolkit'));
const toolkitPython = path.join(toolkit, '.venv', 'Scripts', 'python.exe');
export const python = process.env.PYTHON || (existsSync(toolkitPython) ? toolkitPython : 'python');

/** Run one iphone.py command and return its `result`; throw its error sentence. */
export function iphone(...args) {
  const { error, stdout, stderr } = spawnSync(python, ['tests/ios/iphone.py', ...args],
    { cwd: toolkit, encoding: 'utf8', env: { ...process.env, USERSCRIPT_REPO: repo, PYTHONUTF8: '1' } });
  let reply;
  try {
    reply = JSON.parse(stdout);
  } catch {
    throw new Error(`The iPhone toolkit failed: ${error?.message || stderr.trim().split('\n').at(-1)}`);
  }
  // Its owner's work would end with our stop.
  if (args[0] === 'start' && reply.result === 'already running') {
    throw new Error('Another task is using the iPhone through the toolkit.');
  }
  if (!reply.ok) {
    throw new Error([reply.error, reply.detail?.error].filter(Boolean).join(': ') || JSON.stringify(reply));
  }
  return reply.result;
}
