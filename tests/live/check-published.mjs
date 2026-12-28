#!/usr/bin/env node
/**
 * npm run check:published [-- <script.user.js>...]
 * Proves that the public address of each script (default: every script) serves
 * the working copy's version. GitHub lets the file be cached for 5 minutes, so
 * the command waits up to 6 for a version that was just merged.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { runCommand, runScriptBatch } from './suite-runner.mjs';
import { headerProblems, parseScript, publicUrl, readScript, userscriptsAt } from './userscripts.mjs';

const deadline = Date.now() + 6 * 60 * 1000;

async function published(script) {
  const url = publicUrl(script.file);
  for (;;) {
    let problem;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
      const live = parseScript(script.file, Buffer.from(await response.arrayBuffer()));
      if (response.status !== 200) problem = `${url} answers with status ${response.status}`;
      else problem = headerProblems(live).join('; ');
      if (!problem && live.version !== script.version) {
        problem = `${url} serves version ${live.version}, and the working copy has ${script.version}`;
      }
    } catch {
      problem = `${url} cannot be reached`;
    }
    if (!problem) return `PASS ${script.file} ${script.version}`;
    if (Date.now() > deadline) throw new Error(problem);
    await sleep(15000);
  }
}

await runCommand(async () => {
  const files = process.argv.length > 2 ? process.argv.slice(2) : userscriptsAt('HEAD');
  return runScriptBatch(await Promise.all(files.map(file => readScript(file))), published);
});
