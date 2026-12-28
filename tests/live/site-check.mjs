#!/usr/bin/env node
/**
 * npm run check:sites [-- instacart|walmart] [--neon|--iphone]
 * Checks the installed Instacart and Walmart scripts on the live sites, in Opera
 * Neon and in Safari on the iPhone. Each page gets one line:
 *   PASS     the installed version is the working copy's and it did its job
 *   FAIL     it did not
 *   BLOCKED  the page or the device could not be used; the line says what to do
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { iphone } from './iphone.mjs';
import { attach, closeTarget, evaluate, openTarget } from './neon.mjs';
import { readScript } from './userscripts.mjs';

export const SCRIPTS = { instacart: 'instacart_ad_remover.user.js', walmart: 'walmart_sold_by_walmart.user.js' };
const COSTCO = 'https://sameday.costco.ca/store/costco-canada/s?k=chips';
const WALMART = 'https://www.walmart.ca/en/search?q=milk';
export const PAGES = [
  { site: 'instacart', device: 'neon', url: COSTCO },
  { site: 'instacart', device: 'iphone', url: COSTCO },
  // Neon only: the toolkit refuses instacart.ca, where it cannot confirm the sign-in.
  { site: 'instacart', device: 'neon', url: 'https://www.instacart.ca/store/metro/s?k=chips' },
  { site: 'walmart', device: 'neon', url: WALMART },
  { site: 'walmart', device: 'iphone', url: WALMART },
];

/**
 * In-page, as a function body for Neon and for the toolkit's read-only probe:
 * what the page shows now. It then scrolls one screen for the next read.
 */
const instacartState = ({ words, hiddenClass }) => `
  const words = new Set(${JSON.stringify(words)});
  const visible = el => {
    for (let n = el; n; n = n.parentElement) {
      const style = getComputedStyle(n);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    }
    return el.getClientRects().length > 0;
  };
  const sponsored = value => {
    const text = (value || '').toLowerCase().replace(/[^a-z]/g, '');
    return text.length <= 40 && (words.has(text) || text.includes('sponsored'));
  };
  const svg = image => /^data:image\\/svg|\\.svg([?#]|$)/i.test(image.currentSrc || image.src);
  const carries = el => sponsored(el.textContent) ||
    ['alt', 'aria-label', 'title'].some(name => sponsored(el.getAttribute(name))) ||
    (el.matches('img') && svg(el) && el.naturalHeight > 0 && el.naturalWidth >= 3 * el.naturalHeight);
  // Only the smallest element counts: a visible card can contain hidden label text.
  const labels = [...document.body.querySelectorAll('*')].filter(el => carries(el) && ![...el.children].some(carries));
  const state = {
    path: location.pathname,
    version: document.documentElement.getAttribute('data-instacart-ad-remover-version'),
    products: [...document.querySelectorAll('[data-item-card="true"], [role="group"][aria-label="Product"]')].filter(visible).length,
    leaks: labels.filter(visible).map(el => el.outerHTML.slice(0, 200)),
    hiddenAds: [...document.querySelectorAll('.${hiddenClass}')].filter(el => el.querySelector('[data-cfp-eligible]') ||
      [...el.querySelectorAll('img')].some(svg) || labels.some(label => el.contains(label))).length,
  };
  window.scrollBy(0, innerHeight);
  return JSON.stringify(state);`;

const walmartState = `
  return JSON.stringify({
    path: location.pathname,
    version: document.documentElement.getAttribute('data-walmart-sold-by-walmart-version'),
    sellers: new URL(location.href).searchParams.getAll('facet').flatMap(facet => facet.split('||'))
      .filter(facet => /^retailer_type:/i.test(facet)),
  });`;

/** Read the page every second until it is as expected, for at most 25 s; the last state is judged. */
async function settle(read, expected) {
  const deadline = Date.now() + 25000;
  for (;;) {
    try {
      const state = await read();
      if (expected(state) || Date.now() > deadline) return state;
    } catch (error) {
      if (Date.now() > deadline) throw error; // Earlier, the page can be between two addresses.
    }
    await sleep(1000);
  }
}

/** Why the page cannot be judged at all, or null: a robot check or a sign-in moves the browser elsewhere. */
function movedAway(state, { url, device }) {
  if (state.path === new URL(url).pathname) return null;
  const next = device === 'neon'
    ? 'Open the address in a browser task of the Home PC gateway, wait as the walmart-canada-shopping skill says, and run this again.'
    : 'Pass the check on the iPhone and run this again.';
  return { status: 'BLOCKED', detail: `the site moved to ${state.path}, a robot check or a sign-in. ${next}` };
}

const wrongVersion = (state, script) => state.version === script.version ? null :
  { status: 'FAIL', detail: `the page runs ${state.version ? `version ${state.version}` : 'no version'} of ${script.file}, expected ${script.version}` };

async function checkInstacart(page, readPage) {
  const script = await readScript(SCRIPTS.instacart);
  const source = script.source.toString('utf8');
  const constant = pattern => {
    const found = source.match(pattern);
    if (!found) throw new Error(`${script.file} has no ${pattern}`);
    return found[1];
  };
  const body = instacartState({
    words: JSON.parse(constant(/const SPONSORED_TEXTS = new Set\((\[[^\]]*\])\)/).replaceAll("'", '"')),
    hiddenClass: constant(/const HIDDEN_CLASS = '([^']+)'/),
  });
  const read = () => settle(() => readPage(body), seen => seen.version && seen.products);

  let hiddenAds = 0;
  for (let screen = 0; screen < 8; screen += 1) {
    let state = await read();
    if (state.leaks.length) {
      // The script's next pass, at most 1.5 s later, hides a placement that has just loaded.
      await sleep(2000);
      state = await read();
    }
    const problem = movedAway(state, page) || wrongVersion(state, script);
    if (problem) return problem;
    if (!state.products) return { status: 'FAIL', detail: 'no product is visible' };
    if (state.leaks.length) return { status: 'FAIL', detail: `a sponsored label is visible: ${state.leaks[0]}` };
    hiddenAds = Math.max(hiddenAds, state.hiddenAds);
    await sleep(1000);
  }
  return { status: 'PASS', detail: `version ${script.version}, ${hiddenAds
    ? `${hiddenAds} sponsored placements hidden, none visible` : 'no ad was served, so hiding was not tested'}` };
}

async function checkWalmart(page, readPage) {
  const script = await readScript(SCRIPTS.walmart);
  const filtered = ({ sellers }) => sellers.length === 1 && sellers[0] === 'retailer_type:Walmart';
  const state = await settle(() => readPage(walmartState), seen => seen.version && filtered(seen));
  return movedAway(state, page) || wrongVersion(state, script) || (filtered(state)
    ? { status: 'PASS', detail: `version ${script.version}, the address got the filter retailer_type:Walmart` }
    : { status: 'FAIL', detail: `the address has the seller filters ${JSON.stringify(state.sellers)}, expected only retailer_type:Walmart` });
}

const CHECKS = { instacart: checkInstacart, walmart: checkWalmart };

async function inNeon(page) {
  const target = await openTarget(page.url);
  try {
    const client = await attach(target);
    try {
      return await CHECKS[page.site](page, async body => JSON.parse(await evaluate(client, `(() => {${body}})()`)));
    } finally {
      client.close();
    }
  } finally {
    await closeTarget(target.id);
  }
}

async function onIphone(page) {
  try {
    iphone('open', page.url);
  } catch (error) {
    if (error.message.startsWith('BLOCKED_LOGIN')) {
      throw new Error(`${error.message}. Put a Safari tab in front that is signed in there, not a private one, and run this again.`);
    }
    // The toolkit gives up when a robot check moved the tab; say where it is.
    const { location } = iphone('status');
    const moved = location?.href && movedAway({ path: new URL(location.href).pathname }, page);
    if (moved) return moved;
    throw error;
  }
  return CHECKS[page.site](page, async body => iphone('probe', body));
}

/** Check each page; the iPhone's pages share one toolkit session. */
export async function checkSites(pages) {
  const results = [];
  const check = async (page, task) => {
    const outcome = await task(page).catch(error => ({ status: 'BLOCKED', detail: error.message }));
    results.push({ ...page, ...outcome });
  };
  for (const page of pages.filter(({ device }) => device === 'neon')) await check(page, inNeon);
  const phonePages = pages.filter(({ device }) => device === 'iphone');
  if (phonePages.length) {
    let unusable = null;
    try { iphone('start'); } catch (error) { unusable = error; }
    for (const page of phonePages) await check(page, unusable ? async () => { throw unusable; } : onIphone);
    if (!unusable) {
      try {
        iphone('stop');
      } catch (error) {
        for (const result of results.filter(({ device }) => device === 'iphone')) {
          Object.assign(result, { status: 'FAIL', detail: `${result.detail}; the toolkit did not end its session cleanly: ${error.message}` });
        }
      }
    }
  }
  return results;
}

export const resultLine = ({ site, device, url, status, detail }) =>
  `${status} ${site} on ${device === 'neon' ? 'Neon' : 'the iPhone'} (${new URL(url).hostname}): ${detail}`;

if (import.meta.main) {
  const args = process.argv.slice(2);
  const wanted = (values, value) => !values.some(item => args.includes(item)) || args.includes(value);
  const results = await checkSites(PAGES.filter(({ site, device }) =>
    wanted(Object.keys(SCRIPTS), site) && wanted(['--neon', '--iphone'], `--${device}`)));
  for (const result of results) console.log(resultLine(result));
  if (results.some(({ status }) => status !== 'PASS')) process.exitCode = 1;
}
