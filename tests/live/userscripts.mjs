/** This repository's userscripts: their files, headers, versions and public addresses; and its filter list. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HEADER_START = '// ==UserScript==';
const END = /^\/\/ ==\/UserScript==/m;
// Numbers between dots, with an optional suffix such as -macaque-clean.
const VERSION = /^\d+(\.\d+)*(-\S+)?$/;

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

/** The working copy's filter list, with a name that tells it from the published one in AdGuard. */
export const temporaryList = () => readFileSync(path.join(repo, 'adguard-personal.txt'), 'utf8')
  .replace(/^! Title: .*$/m, '! Title: Temporary list from the PC');

/** The userscripts in one commit. */
export const userscriptsAt = ref => git('ls-tree', '--name-only', ref).split('\n')
  .filter(file => file.endsWith('.user.js'));

/** A script's bytes and header fields, given the bytes. */
export function parseScript(file, source) {
  const header = source.toString('utf8').split(END)[0];
  const field = key => header.match(new RegExp(`^// @${key}[ \\t]+(\\S.*)$`, 'm'))?.[1].trim();
  return { file, source, name: field('name'), version: field('version'),
    downloadURL: field('downloadURL'), updateURL: field('updateURL') };
}

/** The script in the working copy, or in the commit `ref`. */
export async function readScript(file, ref) {
  return parseScript(file, ref
    ? execFileSync('git', ['show', `${ref}:${file}`], { cwd: repo, maxBuffer: 16 * 1024 * 1024 })
    : await readFile(path.join(repo, file)));
}

/** The address every installed copy looks for updates at. */
export function publicUrl(file) {
  const [, slug] = git('remote', 'get-url', 'origin').match(/([^/:]+\/[^/]+?)(?:\.git)?$/);
  return `https://raw.githubusercontent.com/${slug}/main/${file}`;
}

/** Compare the numbers between the dots; a suffix such as -macaque-clean does not count. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map(version => version.split('-')[0].split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const difference = (x[i] || 0) - (y[i] || 0);
    if (difference) return difference;
  }
  return 0;
}

/** One phrase for each fault in the script's header; `base` is the version it replaces, if any. */
export function headerProblems(script, base) {
  const address = publicUrl(script.file);
  const numbered = VERSION.test(script.version);
  return [
    !script.source.toString('utf8').startsWith(HEADER_START) && `its first bytes are not "${HEADER_START}"`,
    !END.test(script.source.toString('utf8')) && 'its header is not closed',
    !script.name && 'it has no @name',
    !script.version && 'it has no @version',
    script.version && !numbered && `its @version ${script.version} is not numbers with dots between them`,
    script.downloadURL !== address && `its @downloadURL is not ${address}`,
    script.updateURL !== address && `its @updateURL is not ${address}`,
    base && numbered && compareVersions(script.version, base.version) <= 0 &&
      `its version ${script.version} is not higher than ${base.version}`,
  ].filter(Boolean);
}
