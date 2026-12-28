/** The connection to Opera Neon through its DevTools port, for every live check. */
import { setTimeout as sleep } from 'node:timers/promises';

export const DEBUG_HOST = process.env.NEON_DEBUG_HOST || 'http://127.0.0.1:9223';
const TIMEOUT_MS = 20000;

async function request(path, options) {
  try {
    return await fetch(`${DEBUG_HOST}${path}`, options);
  } catch {
    throw new Error(`Opera Neon cannot be reached at ${DEBUG_HOST}.`);
  }
}

export const listTargets = async () => (await request('/json/list')).json();
export const openTarget = async url => (await request(`/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
export const closeTarget = async id => { await request(`/json/close/${id}`); };

class CdpClient {
  constructor(webSocketDebuggerUrl) {
    this.ws = new WebSocket(webSocketDebuggerUrl);
    this.nextId = 1;
    this.pending = new Map();
  }

  async open() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('DevTools connection failed')), { once: true });
    });
    this.ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
    });
  }

  send(method, params = {}) {
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('Browser connection is not open');
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    const timer = setTimeout(() => {
      const waiter = this.pending.get(id);
      if (!waiter) return;
      this.pending.delete(id);
      waiter.reject(new Error(`Timed out waiting for ${method}`));
    }, TIMEOUT_MS);
    this.ws.send(JSON.stringify({ id, method, params }));
    return promise.finally(() => clearTimeout(timer));
  }

  close() {
    this.ws.close();
  }
}

/** Connect to one page that listTargets or openTarget returned. */
export async function attach(target) {
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.open();
  return client;
}

export async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(`Page JavaScript threw\n${JSON.stringify(result.exceptionDetails, null, 2)}`);
  }
  return result.result?.value;
}

/**
 * Poll the page until the expression is truthy. A thrown evaluation (a page that
 * is loading or has no body yet) counts as "not ready"; the last one is reported.
 */
export async function waitFor(client, expression, description, timeoutMs = TIMEOUT_MS) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await evaluate(client, expression);
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${description}\n${JSON.stringify({ last }, null, 2)}`);
}
