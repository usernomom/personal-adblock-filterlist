#!/usr/bin/env node
/**
 * Offers this working copy to devices on the home network, in the background.
 *   npm run serve:userscripts:lan [-- <script.user.js>...]  start, check, print the addresses
 *   npm run serve:userscripts:lan -- --stop                 stop the server
 *   npm run serve:filter-list                               also open a link on the iPhone that adds the
 *                                                           filter list to AdGuard, and wait for the fetch
 *   npm run serve:filter-list -- --again                    only wait for a new fetch, after a revision
 * The server stops by itself 4 hours after the last successful check.
 * Environment: USERSCRIPT_DEV_PORT (default 8767, which the iPhone toolkit also uses).
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { iphone } from './iphone.mjs';
import { runCommand } from './suite-runner.mjs';
import { HEADER_START, parseScript, readScript, repo, temporaryList, userscriptsAt } from './userscripts.mjs';

const LIST = 'adguard-personal.txt';
const HOURS = 4;
const port = Number(process.env.USERSCRIPT_DEV_PORT || 8767);
const stateFile = path.join(tmpdir(), 'userscript-lan-server.json');
const requestLog = path.join(tmpdir(), 'userscript-http.log');
const liveLog = path.join(tmpdir(), 'userscript-live.log');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const localTime = time => new Date(time).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short', hour12: false });

/** Whether the server with this process number answers on the port. */
const answers = pid => fetch(`http://127.0.0.1:${port}/__userscript_server`)
  .then(async response => await response.text() === String(pid), () => false);

/** The state of the server that answers on the port, or null; a stale state file does not count. */
async function runningServer() {
  if (!existsSync(stateFile)) return null;
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  return await answers(state.pid) ? state : null;
}

function stopServer(state) {
  process.kill(state.pid);
  rmSync(stateFile);
}

async function startServer() {
  const server = spawn(process.execPath,
    [path.join(import.meta.dirname, 'serve-userscripts-lan.mjs'), JSON.stringify({ port, stateFile, liveLog, requestLog })],
    { detached: true, stdio: 'ignore', windowsHide: true });
  server.unref();
  for (let attempt = 0; attempt < 20 && server.exitCode === null; attempt += 1) {
    // Only a server that got the port writes the state, so that a second start cannot replace the first one's.
    if (await answers(server.pid)) {
      const state = { pid: server.pid, root: repo, stopsAt: Date.now() + HOURS * 3600 * 1000 };
      writeFileSync(stateFile, JSON.stringify(state));
      return state;
    }
    await sleep(250);
  }
  server.kill();
  throw new Error(`The server did not start; another program probably uses port ${port}.`);
}

/** The PC's address on the network that leads to the internet. */
async function lanAddress() {
  const socket = dgram.createSocket('udp4');
  try {
    socket.connect(53, '8.8.8.8');
    await once(socket, 'connect');
    return socket.address().address;
  } catch {
    throw new Error('The PC has no network connection.');
  } finally {
    socket.close();
  }
}

/**
 * Why Windows Firewall would keep devices on the network out, or null. `rules`
 * are its registry strings, such as "v2.10|Action=Allow|Active=TRUE|Dir=In|...".
 */
export function firewallProblem({ rules, category, program, port: wanted }) {
  const general = /^(v[\d.]+|Action|Active|Dir|Protocol|Profile|App|LPort|LPort2_\d+|Name|Desc|EmbedCtxt|Defer|Edge)$/;
  const matching = rules.map(rule => rule.split('|').filter(Boolean).map(field => field.split('=')))
    .filter(fields => {
      const values = key => fields.filter(([name]) => name === key).map(([, value]) => value.toLowerCase());
      const ports = fields.filter(([name]) => name.startsWith('LPort')).map(([, value]) => value.split('-').map(Number));
      const isOr = (key, value) => !values(key).length || values(key).includes(value.toLowerCase());
      // Any other field narrows the rule: such a permission may leave the phone out, and such a block may cover it.
      return (values('Action')[0] === 'block' || fields.every(([name]) => general.test(name))) &&
        values('Active')[0] === 'true' && values('Dir')[0] === 'in' && isOr('Protocol', '6') &&
        isOr('Profile', category) && isOr('App', program) &&
        (!ports.length || ports.some(([low, high = low]) => low <= wanted && wanted <= high));
    });
  const has = action => matching.some(fields => fields.some(([name, value]) => name === 'Action' && value === action));
  if (has('Block')) return `A Windows Firewall rule blocks ${program} or port ${wanted} on ${category} networks.`;
  if (!has('Allow')) return `No Windows Firewall rule lets devices reach ${program} or port ${wanted} on ${category} networks.`;
  return null;
}

/** The firewall's rules and the network's type. The registry needs no administrator rights; Get-NetFirewallRule does. */
function firewall(address) {
  const query = `
    $key = Get-Item 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\SharedAccess\\Parameters\\FirewallPolicy\\FirewallRules'
    $network = Get-NetConnectionProfile -InterfaceIndex (Get-NetIPAddress -IPAddress '${address}').InterfaceIndex
    @{ rules = @($key.GetValueNames() | ForEach-Object { $key.GetValue($_) })
       category = "$($network.NetworkCategory)".Replace('DomainAuthenticated', 'Domain') } | ConvertTo-Json -Compress`;
  try {
    return JSON.parse(execFileSync('pwsh', ['-NoProfile', '-Command', query],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    throw new Error('PowerShell could not read the Windows Firewall rules.');
  }
}

/** Prove that the address a phone would use serves the working copy of one file. */
async function checkServed(url, file) {
  const response = await fetch(url).catch(() => { throw new Error(`The server does not answer at ${url}.`); });
  const body = Buffer.from(await response.arrayBuffer());
  if (response.status !== 200) throw new Error(`${url} answers with status ${response.status}.`);
  if (file === LIST) {
    if (sha256(body) !== sha256(temporaryList())) throw new Error(`${url} serves another version of the list.`);
    return `${url} (the working copy's filter list)`;
  }
  // The server puts its own address into the header, so the bytes differ there.
  const [served, own] = [parseScript(file, body), await readScript(file)];
  if (!body.toString('utf8').startsWith(HEADER_START) || served.name !== own.name || served.version !== own.version) {
    throw new Error(`${url} does not serve ${own.name} ${own.version}.`);
  }
  return `${url} (version ${own.version})`;
}

/** Start the server unless it runs, prove that a phone can reach the files, and give it 4 more hours. */
async function serve(files) {
  const running = await runningServer();
  if (running && running.root !== repo) {
    throw new Error(`The running server belongs to ${running.root}; it stops at ${localTime(running.stopsAt)}.`);
  }
  const state = running || await startServer();
  try {
    const address = await lanAddress();
    const base = `http://${address}:${port}`;
    const problem = firewallProblem({ ...firewall(address), program: process.execPath, port });
    if (problem) throw new Error(problem);
    const lines = [];
    for (const file of files) lines.push(await checkServed(`${base}/${file}`, file));
    state.stopsAt = Date.now() + HOURS * 3600 * 1000;
    writeFileSync(stateFile, JSON.stringify(state));
    return { base, lines: [...lines, `The server stops at ${localTime(state.stopsAt)}. Requests are logged in ${requestLog}.`] };
  } catch (error) {
    stopServer(state);
    throw new Error(`${error.message} The server is stopped.`);
  }
}

/** Wait until AdGuard, not Safari, has fetched the list as it is now. */
async function adguardFetch(since) {
  const list = sha256(temporaryList());
  const deadline = Date.now() + 30 * 60 * 1000;
  while (Date.now() < deadline) {
    const fetched = readFileSync(requestLog, 'utf8').split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
      .find(entry => Date.parse(entry.at) >= since && entry.method === 'GET' && entry.path === `/${LIST}` && entry.status === 200 &&
        entry.sha256 === list && /AdGuard/i.test(entry.agent));
    if (fetched) return `AdGuard fetched the current list at ${localTime(fetched.at)}.`;
    await sleep(1000);
  }
  throw new Error('AdGuard did not fetch the current list within 30 minutes.');
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  await runCommand(async () => {
    if (args.includes('--stop')) {
      const running = await runningServer();
      if (!running) return ['No server is running.'];
      if (running.root !== repo) throw new Error(`The running server belongs to ${running.root}; stop it there.`);
      stopServer(running);
      return ['The server is stopped.'];
    }
    if (!args.includes('--filter-list')) return (await serve(args.length ? args : userscriptsAt('HEAD'))).lines;

    const { base, lines } = await serve([LIST]);
    for (const line of lines) console.log(line);
    const since = Date.now();
    if (args.includes('--again')) {
      console.log("Refresh AdGuard's filters on the iPhone now.");
    } else {
      iphone('start');
      let shown = true;
      try {
        iphone('open', `${base}/filter-list`);
      } catch (error) {
        // Safari warns about the plain http address and loads the page only after a tap on Continue.
        shown = error.message.includes('did not become ready');
        if (!shown) throw error;
      } finally {
        iphone('stop', ...(shown ? ['--keep-tab'] : []));
      }
      console.log("On the iPhone, tap Continue in Safari's warning, then the link.");
    }
    return [await adguardFetch(since)];
  });
}
