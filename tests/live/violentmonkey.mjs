#!/usr/bin/env node
/**
 * npm run neon:install -- <script.user.js>...
 * Installs or updates the working copy of the named scripts in Violentmonkey in
 * Opera Neon, then updates every other script there that is older than on main.
 */
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { attach, closeTarget, listTargets, openTarget, waitFor } from './neon.mjs';
import { runCommand, runScriptBatch } from './suite-runner.mjs';
import { compareVersions, git, readScript, userscriptsAt } from './userscripts.mjs';

const VIOLENTMONKEY = 'chrome-extension://jinjaccalgkegednnccohejagnlnfdag/';

/** The name and version of every script on Violentmonkey's dashboard. */
async function installedInNeon() {
  const target = await openTarget(`${VIOLENTMONKEY}options/index.html`);
  try {
    const page = await attach(target);
    try {
      return await waitFor(page, `(() => {
        const rows = [...document.querySelectorAll('.script')].map(row => ({
          name: row.querySelector('.script-name').innerText.trim(),
          version: row.querySelector('.script-info .version').innerText.trim(),
        }));
        return rows.length ? rows : null;
      })()`, 'the scripts on the Violentmonkey dashboard');
    } finally {
      page.close();
    }
  } finally {
    await closeTarget(target.id);
  }
}

/** In-page: click the install button once the page shows exactly this script. */
const installPageExpression = (script, url) => `(() => {
  const text = document.body.innerText;
  if (!${JSON.stringify([`${script.name}, ${script.version}`, url])}.every(part => text.includes(part))) return null;
  const button = [...document.querySelectorAll('button')].find(b => !b.disabled &&
    /^(Install|Reinstall|Re-install|Update)$/i.test(b.innerText.trim()));
  if (!button) return null;
  button.click();
  return button.innerText.trim();
})()`;

/** Install a script that readScript returned, and prove it on the dashboard. */
export async function installScript(script, { allowNew = false } = {}) {
  if (!allowNew && !(await installedInNeon()).some(row => row.name === script.name)) {
    throw new Error(`${script.file} is not installed in Neon; install it once with npm run neon:install -- ${script.file}`);
  }
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(script.source);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/${script.file}`;
    const opened = await openTarget(url);
    try {
      // Violentmonkey turns the opened tab into its install page. Other agents'
      // install pages can be open at the same time, so look at this tab only.
      let confirm = null;
      for (let attempt = 0; attempt < 60 && !confirm; attempt += 1) {
        confirm = (await listTargets()).find(target =>
          target.id === opened.id && target.url.startsWith(`${VIOLENTMONKEY}confirm/`));
        if (!confirm) await sleep(250);
      }
      if (!confirm) throw new Error(`Violentmonkey did not open its install page for ${script.file}`);
      const page = await attach(confirm);
      try {
        await waitFor(page, installPageExpression(script, url), `the install button for ${script.name}, ${script.version}`);
        await sleep(2000);
      } finally {
        page.close();
      }
    } finally {
      await closeTarget(opened.id);
    }
  } finally {
    server.close();
    // Neon can keep a spare connection open, which would keep this command running.
    server.closeAllConnections();
  }
  // Violentmonkey's worker can keep the old code in memory after an install
  // (usernomom/agent-setup#214); closed, it starts again and reads the new code.
  const worker = (await listTargets()).find(target =>
    target.type === 'service_worker' && target.url.startsWith(VIOLENTMONKEY));
  if (worker) await closeTarget(worker.id);

  const row = (await installedInNeon()).find(item => item.name === script.name);
  if (row?.version !== script.version) {
    throw new Error(`${script.file}: Neon shows version ${row?.version} after the install, expected ${script.version}`);
  }
  return `${script.file}: ${script.version} installed`;
}

/** The scripts in Neon, except the named ones, that are older than on main; as they are on main. */
export async function olderThanMain(exceptNames) {
  git('fetch', '--quiet', 'origin', 'main');
  const rows = await installedInNeon();
  const scripts = await Promise.all(userscriptsAt('origin/main').map(file => readScript(file, 'origin/main')));
  return scripts.filter(script => {
    const row = rows.find(item => item.name === script.name);
    return row && !exceptNames.includes(script.name) && compareVersions(row.version, script.version) < 0;
  });
}

if (import.meta.main) {
  await runCommand(async () => {
    const named = await Promise.all(process.argv.slice(2).map(file => readScript(file)));
    const scripts = [...named, ...await olderThanMain(named.map(script => script.name))];
    return runScriptBatch(scripts, script => installScript(script, { allowNew: true }));
  });
}
