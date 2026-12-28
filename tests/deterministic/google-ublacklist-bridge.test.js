const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const repoRoot = path.resolve(__dirname, '..', '..');
const scriptPath = path.join(repoRoot, 'google_news_ublacklist_bridge.user.js');
const source = fs.readFileSync(scriptPath, 'utf8');

const MOBILE_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 ' +
    '(KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

// GM storage shared across harnesses, like one userscript's storage across
// page loads. The bridge may only delete 13.3.0's key from it.
function createStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        values,
        deleted: [],
        get(key, fallback) { return values.has(key) ? values.get(key) : fallback; },
        set(key, value) { values.set(key, value); },
        delete(key) { this.deleted.push(key); values.delete(key); },
    };
}

// Trimmed from the 2026-10-30 iPhone Safari capture
// (q=cast iron seasoning reddit): a name-only organic card carries only the
// "Site · qualifier" line, a comments/age line and the heading, all inside one
// /goto anchor. A cited card shows its host in the same span.ob9lvb slot.
function organicCard({ id, goto, site, meta = '30+ comments · 8 years ago', title = 'Result title', thumbAlt = null, entryKey = null }) {
    return `<div id="${id}" class="Ww4FFb vt6azd">` +
        (entryKey === null ? '' : `<div jsdata="l7Bhpb;_;${entryKey}"></div>`) +
        `<a class="UBFage" href="${goto}" ping="/url?sa=t&amp;source=web&amp;url=${goto.split('url=')[1]}">` +
        '<div data-snf="tyjmbc"><div class="kb0PBd cvP2Ce">' +
        '<span class="fJCbT"><img class="XNo5Ab" src="data:image/png;base64,iVBORw0KGgo=" alt=""></span>' +
        `<div class="GkAmnd ZaCDgb RES9jf">${site.replace(/ · /g, '&nbsp;·&nbsp;')}</div>` +
        `<span class="nC62wb VndCse ob9lvb" role="text">${meta}</span></div>` +
        `<div class="F0FGWb" aria-level="3" role="heading"><div role="link"><span>${title}</span></div></div>` +
        '</div></a>' +
        // Profile cards add a thumbnail link (its own /goto token) whose image
        // alt reads "<query> from <host>" (capture-social-3).
        (thumbAlt === null ? '' : `<a href="${goto}-thumb"><div class="uhHOwf ez24Df">` +
            `<img alt="${thumbAlt}" src="data:image/gif;base64,AA=="></div></a>`) +
        '</div>';
}

// uBlacklist match patterns follow WebExtension match patterns
// (developer.mozilla.org .../Match_patterns): scheme * is http or https, host
// *.example.com is example.com or any subdomain, * in the path is any text.
// uBlacklist's "Block this site" suggests *://*.<registrable domain>/* when
// "block whole sites" is on (its default), else *://<exact host>/*
// (iorate/ublacklist src/scripts/shared/interactive-ruleset.ts).
function matchesUBlacklistPattern(pattern, url) {
    const parts = pattern.match(/^(\*|https?):\/\/(\*|\*\.[^/*]+|[^/*]+)(\/.*)$/);
    if (!parts) throw new Error(`not a match pattern: ${pattern}`);
    const [, scheme, host, pathGlob] = parts;
    const target = new URL(url);
    const schemeOk = scheme === '*' ? /^https?:$/.test(target.protocol) : target.protocol === `${scheme}:`;
    const hostOk = host === '*' ||
        (host.startsWith('*.')
            ? target.hostname === host.slice(2) || target.hostname.endsWith(host.slice(1))
            : target.hostname === host);
    const pathRe = new RegExp(`^${pathGlob.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    return schemeOk && hostOk && pathRe.test(target.pathname + target.search);
}

// The bridge's page-memory site names, as a plain object of this realm.
function learned(h) {
    return JSON.parse(JSON.stringify(h.api.learnedSites));
}

function proxyOf(root) {
    return root.querySelector(':scope > [data-ub-google-source-proxy] a');
}

// A later result batch: long enough for the bridge's 1 s release bound.
async function settleBatch(h) {
    await settle(h);
    await settle(h);
}

async function frames(h, count = 2) {
    for (let i = 0; i < count; i += 1) {
        await new Promise((resolve) => h.frame(resolve));
    }
}

// Real wait, then rounds of animation frames and 250 ms of the bridge's fake
// timers, so verdict delays and load-based releases complete.
async function settle(h, ms = 50) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    for (let round = 0; round < 3; round += 1) {
        await frames(h);
        h.tick?.(250);
    }
    await frames(h);
}

// A model of uBlacklist 10.1.2's content script (src/scripts/content-script/
// filter.ts at tag v10.1.2): it marks every matched root data-ub-result="1",
// reads the URL from the first .UBFage / a[role=presentation] href (a relative
// /goto href reads as no URL), sets data-ub-block="1" on a blocked URL, and
// re-judges a marked root in the next animation frame after a childList or
// href mutation inside it changes that URL. manual: judge only on flush().
function installFakeUBlacklist(h, { blocked = [], manual = false, roots = '.Ww4FFb, .vt6azd' } = {}) {
    const { window: w, document: d } = h;
    d.documentElement.setAttribute('data-ub-hide-blocked-results', '1');
    const urls = new Map();
    const urlOf = (root) => {
        const href = root.querySelector('.UBFage, a[role="presentation"]')?.getAttribute('href');
        try { return href ? new URL(href).href : null; } catch { return null; }
    };
    const isBlocked = (url) => {
        if (!url) return false;
        const host = new URL(url).hostname;
        return blocked.some((b) => host === b || host.endsWith(`.${b}`));
    };
    const judge = (root) => {
        const url = urlOf(root);
        urls.set(root, url);
        root.setAttribute('data-ub-result', '1');
        root.removeAttribute('data-ub-block');
        if (isBlocked(url)) root.setAttribute('data-ub-block', '1');
    };
    const scan = () => {
        for (const root of d.querySelectorAll(roots)) if (!root.hasAttribute('data-ub-result')) judge(root);
    };
    let pending = [];
    let observer;
    const observe = () => observer.observe(d.body, { childList: true, attributes: true, attributeFilter: ['href'], subtree: true });
    const process = () => {
        observer.disconnect();
        try {
            const changed = new Set();
            for (const record of pending) {
                const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
                for (let root = target?.closest('[data-ub-result]'); root; root = root.parentElement?.closest('[data-ub-result]') ?? null) {
                    changed.add(root);
                }
            }
            pending = [];
            for (const root of changed) if (urlOf(root) !== urls.get(root)) judge(root);
            scan();
        } finally {
            observe();
        }
    };
    observer = new w.MutationObserver((records) => {
        if (!pending.length && !manual) w.requestAnimationFrame(process);
        pending.push(...records);
    });
    scan();
    observe();
    return { flush: process, stop: () => observer.disconnect() };
}

// Samples whether el is visible at every mutation checkpoint and every frame.
function watchVisible(h, el) {
    const seen = [];
    const sample = () => seen.push(el.isConnected && h.window.getComputedStyle(el).display !== 'none');
    const observer = new h.window.MutationObserver(sample);
    observer.observe(h.document.documentElement, { attributes: true, childList: true, subtree: true });
    let on = true;
    const loop = () => {
        if (!on) return;
        sample();
        h.window.requestAnimationFrame(loop);
    };
    h.window.requestAnimationFrame(loop);
    return {
        stop() { on = false; observer.disconnect(); },
        everVisible() { return seen.some(Boolean); },
    };
}

function createHarness({
    html,
    wjd = {},
    gmRequest = () => null,
    url = 'https://www.google.com/search?q=bridge-regression',
    userAgent = '',
    storage = createStorage(),
    fakeTimers = true,
    sizes = null,
    visibility = 'checkVisibility',
}) {
    const dom = new JSDOM(
        `<!doctype html><html><head></head><body>${html}</body></html>`,
        {
            url,
            runScripts: 'outside-only',
            pretendToBeVisual: true,
        },
    );
    const { window } = dom;

    if (userAgent) {
        Object.defineProperty(window.navigator, 'userAgent', {
            configurable: true,
            value: userAgent,
        });
    }

    Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
        configurable: true,
        get() { return this.textContent || ''; },
        set(value) { this.textContent = value; },
    });

    // Record every request path a userscript could use; the bridge must use none.
    const requests = [];
    const record = (api) => (details) => {
        requests.push({ api, url: details?.url ?? String(details) });
        return gmRequest(details);
    };
    window.W_jd = wjd;
    window.GM_xmlhttpRequest = record('GM_xmlhttpRequest');
    window.GM = { xmlHttpRequest: record('GM.xmlHttpRequest'), xmlhttpRequest: record('GM.xmlhttpRequest') };
    window.fetch = (input) => { requests.push({ api: 'fetch', url: String(input) }); return new Promise(() => {}); };
    window.navigator.sendBeacon = (target) => { requests.push({ api: 'sendBeacon', url: String(target) }); return true; };
    const nativeOpen = window.XMLHttpRequest.prototype.open;
    window.XMLHttpRequest.prototype.open = function open(method, target, ...rest) {
        requests.push({ api: 'XMLHttpRequest', url: String(target) });
        return nativeOpen.call(this, method, target, ...rest);
    };
    window.GM_getValue = (key, fallback) => storage.get(key, fallback);
    window.GM_setValue = (key, value) => storage.set(key, value);
    window.GM_deleteValue = (key) => storage.delete(key);
    // Fake window timers: the bridge's setTimeout calls wait for h.tick(ms).
    const timers = [];
    let now = 0;
    if (fakeTimers) {
        window.setTimeout = (fn, ms = 0, ...args) => {
            timers.push({ at: now + ms, run: () => fn(...args) });
            return timers.length;
        };
    }
    // Element heights by id (others 20 px), all full-width, so the bridge's
    // semantic-root search sees real card geometry.
    if (sizes) {
        window.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
            const height = sizes[this.id] ?? 20;
            return { x: 0, y: 0, top: 0, left: 0, width: window.innerWidth, height, right: window.innerWidth, bottom: height };
        };
    }
    // jsdom has no layout. An element renders when it is connected and
    // neither it nor an ancestor computes to display:none. 'checkVisibility'
    // models Safari 17.4+; 'rects' models older engines, which give a box
    // list only to a rendered element.
    const rendered = (element) => {
        if (!element.isConnected) return false;
        for (let node = element; node; node = node.parentElement) {
            if (window.getComputedStyle(node).display === 'none') return false;
        }
        return true;
    };
    if (visibility === 'checkVisibility') {
        window.Element.prototype.checkVisibility = function checkVisibility() { return rendered(this); };
    } else {
        delete window.Element.prototype.checkVisibility;
        window.Element.prototype.getClientRects = function getClientRects() {
            return rendered(this) ? [this.getBoundingClientRect()] : [];
        };
    }
    // Count the animation-frame callbacks the page schedules; the harness's
    // own frame waits use the native function and are not counted.
    const nativeFrame = window.requestAnimationFrame.bind(window);
    let frameRequests = 0;
    window.requestAnimationFrame = (callback) => {
        frameRequests += 1;
        return nativeFrame(callback);
    };
    window.eval(source);

    return {
        window,
        document: window.document,
        api: window.__UB_GOOGLE_BRIDGE__,
        requests,
        storage,
        frame: nativeFrame,
        get frameRequests() { return frameRequests; },
        tick(ms) {
            now += ms;
            for (const timer of timers.filter((item) => !item.done && item.at <= now).sort((a, b) => a.at - b.at)) {
                timer.done = true;
                timer.run();
            }
        },
        close() { window.close(); },
    };
}

function mapping(goto, target) {
    return { [`entry-${goto}`]: [goto, target] };
}

test('protected ordinary result is quarantined until uBlacklist classifies it', async () => {
    const goto = '/goto?url=opaque-yahoo';
    const target = 'https://finance.yahoo.com/article';
    const h = createHarness({
        html:
            `<div id="result" class="Ww4FFb vt6azd">` +
            `<a href="${goto}"><h3>Yahoo Finance</h3></a></div>`,
        wjd: mapping(goto, target),
    });

    const root = h.document.getElementById('result');
    const proxy = root.querySelector(':scope > [data-ub-google-source-proxy] a');

    assert.equal(h.window.getComputedStyle(root).display, 'none');
    assert.ok(proxy, 'bridge should still add the real-destination proxy for uBlacklist');
    assert.equal(proxy.href, target);
    assert.equal(h.api.resolveGoto(goto), target);

    // The bridge's own quarantine lifts once uBlacklist can have judged the proxy.
    await settle(h);
    assert.equal(h.window.getComputedStyle(root).display, 'none');
    h.document.documentElement.setAttribute('data-ub-hide-blocked-results', '1');
    root.setAttribute('data-ub-result', '1');
    assert.notEqual(h.window.getComputedStyle(root).display, 'none');

    root.setAttribute('data-ub-block', '1');
    assert.equal(h.window.getComputedStyle(root).display, 'none');

    root.removeAttribute('data-ub-block');
    root.removeAttribute('data-ub-result');
    assert.equal(h.window.getComputedStyle(root).display, 'none');
    h.close();
});

test('one unresolved result does not delay an independently classified sibling', () => {
    const h = createHarness({
        html:
            '<div id="rso">' +
            '<div id="pending" class="Ww4FFb"><a class="UBFage" href="https://blocked.example/"><h3>Pending</h3></a></div>' +
            '<div id="allowed" class="Ww4FFb" data-ub-result="1"><a class="UBFage" href="https://allowed.example/"><h3>Allowed</h3></a></div>' +
            '</div>',
    });

    assert.notEqual(h.window.getComputedStyle(h.document.getElementById('rso')).display, 'none');
    assert.equal(h.window.getComputedStyle(h.document.getElementById('pending')).display, 'none');
    assert.notEqual(h.window.getComputedStyle(h.document.getElementById('allowed')).display, 'none');
    h.close();
});

test('gap collapse does not hide an allowed sibling inside a shared mobile slot', () => {
    const goto = '/goto?url=opaque-massimo-shared-slot';
    const target = 'https://www.massimodutti.com/ca/men/jackets/leather-n1375';
    const h = createHarness({
        html:
            '<div id="slot" class="Rb7Fnd">' +
            '<div id="massimo" class="Ww4FFb vt6azd">' +
            `<a href="${goto}"><h3>Massimo Dutti</h3></a></div>` +
            '<div id="blocked" class="Ww4FFb vt6azd" data-ub-result="1" data-ub-block="1">' +
            '<a class="UBFage" href="https://blocked.example/"><h3>Blocked sibling</h3></a></div>' +
            '</div>',
        wjd: mapping(goto, target),
        userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 ' +
            '(KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
    });

    const html = h.document.documentElement;
    const slot = h.document.getElementById('slot');
    html.setAttribute('data-ub-hide-blocked-results', '1');

    assert.notEqual(
        h.window.getComputedStyle(slot).display,
        'none',
        'a blocked sibling must not collapse the shared slot containing an allowed bridged result',
    );
    h.close();
});

test('mixed-domain module quarantines nested results independently instead of gating the parent', () => {
    const h = createHarness({
        html:
            '<div id="group" class="Ww4FFb">' +
            '<div id="reddit-item" class="xYkm8c"><a class="zReHs" href="https://www.reddit.com/r/Kombucha/">Reddit</a></div>' +
            '<div id="quora-item" class="xYkm8c"><a class="zReHs" href="https://www.quora.com/What-is-kombucha">Quora</a></div>' +
            '</div>',
    });

    const group = h.document.getElementById('group');
    const reddit = h.document.getElementById('reddit-item');
    const quora = h.document.getElementById('quora-item');

    assert.notEqual(h.window.getComputedStyle(group).display, 'none');
    assert.equal(h.window.getComputedStyle(reddit).display, 'none');
    assert.equal(h.window.getComputedStyle(quora).display, 'none');

    reddit.setAttribute('data-ub-result', '1');
    assert.notEqual(h.window.getComputedStyle(reddit).display, 'none');
    assert.equal(h.window.getComputedStyle(quora).display, 'none');
    h.close();
});

test('desktop g-blk knowledge result is not quarantined by the ordinary-result firewall', () => {
    const h = createHarness({
        html:
            '<div id="knowledge" class="vt6azd g-blk" data-kpid="vise:/m/01smm">' +
            '<div>Columbus, Ohio</div><a href="/search?q=Columbus+Ohio">Columbus Ohio</a></div>',
    });

    assert.notEqual(h.window.getComputedStyle(h.document.getElementById('knowledge')).display, 'none');
    h.close();
});


test('mobile bridged result stays hidden until uBlacklist classifies it, then follows its verdict', async () => {
    const goto = '/goto?url=opaque-massimo-mobile-race';
    const target = 'https://www.massimodutti.com/ca/men/jackets/leather-n1375';
    const h = createHarness({
        html:
            '<div id="massimo" class="Ww4FFb vt6azd">' +
            `<a href="${goto}"><h3>Massimo Dutti</h3></a></div>` +
            '<div id="direct" class="Ww4FFb vt6azd">' +
            '<a href="https://www.blocked-example.com/page"><h3>Direct blocked</h3></a></div>',
        wjd: mapping(goto, target),
        userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 ' +
            '(KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
    });

    const html = h.document.documentElement;
    html.setAttribute('data-ub-hide-blocked-results', '1');
    const massimo = h.document.getElementById('massimo');
    const direct = h.document.getElementById('direct');
    await new Promise((resolve) => setTimeout(resolve, 200));
    await new Promise((resolve) =>
        h.window.requestAnimationFrame(() => h.window.requestAnimationFrame(resolve)),
    );

    for (const root of [massimo, direct]) {
        assert.ok(root.querySelector(':scope > [data-ub-google-source-proxy] a'));
        assert.equal(root.getAttribute('data-ub-google-bridge-root'), '1');
        assert.equal(
            h.window.getComputedStyle(root).display,
            'none',
            'a bridged result must stay hidden while uBlacklist has not judged it yet (slow uBlacklist on iPhone)',
        );
    }

    await settle(h);
    direct.setAttribute('data-ub-result', '1');
    direct.setAttribute('data-ub-block', '1');
    assert.equal(h.window.getComputedStyle(direct).display, 'none');

    massimo.setAttribute('data-ub-result', '1');
    assert.notEqual(h.window.getComputedStyle(massimo).display, 'none');
    h.close();
});
test('explicit Images page result roots are not quarantined by the ordinary-result firewall', () => {
    const h = createHarness({
        html:
            '<div id="desktop-image" class="ivg-i"><a class="EZAeBe" href="https://images.example/a">A</a></div>' +
            '<div id="mobile-image" class="DyfMyc"><a href="https://images.example/b">B</a></div>',
        url: 'https://www.google.com/search?q=cats&udm=2',
    });

    assert.notEqual(h.window.getComputedStyle(h.document.getElementById('desktop-image')).display, 'none');
    assert.notEqual(h.window.getComputedStyle(h.document.getElementById('mobile-image')).display, 'none');
    h.close();
});

test('uBlacklist show-blocked toggle reveals classified blocked results', () => {
    const h = createHarness({
        html:
            '<div id="blocked" class="Ww4FFb" data-ub-result="1" data-ub-block="1">' +
            '<a class="UBFage" href="https://blocked.example/"><h3>Blocked</h3></a></div>' +
            '<div id="pending" class="Ww4FFb">' +
            '<a class="UBFage" href="https://pending.example/"><h3>Pending</h3></a></div>',
    });
    const html = h.document.documentElement;
    const blocked = h.document.getElementById('blocked');
    const pending = h.document.getElementById('pending');

    html.setAttribute('data-ub-hide-blocked-results', '1');
    assert.equal(h.window.getComputedStyle(blocked).display, 'none');

    html.removeAttribute('data-ub-hide-blocked-results');
    assert.notEqual(h.window.getComputedStyle(blocked).display, 'none');
    assert.equal(h.window.getComputedStyle(pending).display, 'none', 'unclassified results stay quarantined');

    html.setAttribute('data-ub-hide-blocked-results', '1');
    assert.equal(h.window.getComputedStyle(blocked).display, 'none');
    h.close();
});

test('mobile News tab quarantines only news cards, not their unclassified Ww4FFb wrappers', () => {
    const h = createHarness({
        html:
            '<div id="tools" class="Ww4FFb vt6azd"><a href="/search?q=x&tbm=nws&tbs=qdr:h">Past hour</a></div>' +
            '<div id="wrapper" class="Ww4FFb vt6azd">' +
            '<div id="card" data-news-cluster-id="1">' +
            '<a href="https://news.example/story"><div role="heading" aria-level="3">Story</div></a></div></div>',
        url: 'https://www.google.com/search?q=intel+14a&tbm=nws',
        userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 ' +
            '(KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
    });
    const card = h.document.getElementById('card');

    assert.notEqual(h.window.getComputedStyle(h.document.getElementById('tools')).display, 'none');
    assert.notEqual(h.window.getComputedStyle(h.document.getElementById('wrapper')).display, 'none');
    assert.equal(h.window.getComputedStyle(card).display, 'none');

    card.setAttribute('data-ub-result', '1');
    assert.notEqual(h.window.getComputedStyle(card).display, 'none');
    h.close();
});

function hasPendingAttribute(document) {
    return Boolean(document.querySelector('[data-ub-google-bridge-pending], [data-ub-google-news-pending]'));
}

const capture = require('../fixtures/google-mobile-reddit-name-only.json');

// Google's own inline script form, as it stays in the DOM after Google has
// emptied the W_jd values.
function inlineDataScript(entries) {
    return `<script>(function(){var m=${JSON.stringify(entries)};var a=m;` +
        'if(window.W_jd)for(var b in a)window.W_jd[b]=a[b];else window.W_jd=a;})();</script>';
}

test('name-only, News and mixed pages make no requests and leave no result pending', async () => {
    const pages = [
        {
            name: 'All tab, captured name-only web and video results',
            html: `<div id="rso">${capture.webRoot}${capture.videoRoot}</div>${inlineDataScript(capture.entries)}`,
        },
        {
            name: 'All tab, name-only thread card with "More" links',
            html: '<div id="rso"><div id="thread" class="Ww4FFb vt6azd">' +
                organicCard({ id: 'thread-post', goto: '/goto?url=castiron-thread', site: 'Reddit · r/castiron' })
                    .replace(/^<div id="thread-post" class="Ww4FFb vt6azd">/, '').replace(/<\/div>$/, '') +
                '<a class="ddkIM" href="/goto?url=castiron-thread-answer-1"><span class="EJjDE">More</span></a>' +
                '<a class="ddkIM" href="/goto?url=castiron-thread-answer-2"><span class="EJjDE">More</span></a>' +
                '</div></div>',
        },
        {
            name: 'News tab',
            url: 'https://www.google.com/search?q=intel+14a&tbm=nws',
            html: '<div id="rso">' +
                '<div data-news-cluster-id="c1"><a href="/goto?url=news-1"><div>CBC News</div>' +
                '<div role="heading" aria-level="3">Story one</div></a></div>' +
                '<div data-news-cluster-id="c2"><a href="/goto?url=news-2"><div>The Globe and Mail</div>' +
                '<div role="heading" aria-level="3">Story two</div></a></div></div>',
        },
        {
            name: 'mixed page: cited, name-only, metadata-mapped, Top stories and direct results',
            wjd: mapping('/goto?url=mixed-mapped', 'https://finance.yahoo.com/article'),
            html: '<div id="rso">' +
                organicCard({ id: 'cited', goto: '/goto?url=mixed-cited', site: 'Massimo Dutti', meta: 'https://www.massimodutti.com › ca › men' }) +
                organicCard({ id: 'name-only', goto: '/goto?url=mixed-name-only', site: 'Reddit · r/castiron' }) +
                organicCard({ id: 'mapped', goto: '/goto?url=mixed-mapped', site: 'Yahoo Finance', meta: 'Markets' }) +
                '<div data-news-cluster-id="top-1"><a href="/goto?url=mixed-top-story"><div>CBC News</div>' +
                '<div role="heading" aria-level="3">Top story</div></a></div>' +
                '<div class="Ww4FFb vt6azd"><a class="zReHs" href="https://www.youtube.com/watch?v=Ddu89kmaeTk">YouTube · Vacuum Wars</a></div>' +
                '</div>',
        },
    ];

    for (const page of pages) {
        const h = createHarness({ ...page, userAgent: MOBILE_UA });
        await settle(h, 300);
        assert.deepEqual(h.requests, [], `${page.name}: the bridge must make no requests`);
        assert.equal(hasPendingAttribute(h.document), false, `${page.name}: no result may wait on the bridge`);
        h.close();
    }
});

test('captured name-only web result gets its domain from Google inline data, tied by jsdata before token', async () => {
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: `<div id="rso">${capture.webRoot}</div>${inlineDataScript(capture.entries)}`,
    });
    await settle(h);

    const root = h.document.querySelector('#rso > .Ww4FFb');
    const proxy = proxyOf(root);
    assert.ok(proxy, 'the first result ties to its entry by jsdata although its href token differs');
    assert.equal(proxy.href, 'https://reddit.com/r/castiron/');
    assert.equal(proxy.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'inline-data-path');
    assert.equal(h.window.getComputedStyle(root).display, 'none', 'bridged, so it waits for uBlacklist');
    root.setAttribute('data-ub-result', '1');
    assert.notEqual(h.window.getComputedStyle(root).display, 'none');
    h.close();
});

test('inline data captured at document start and tied by token still resolves after Google empties W_jd', async () => {
    const entry = capture.entries[capture.webEntryKey];
    const webRoot = capture.webRoot
        .replace(/ jsdata="l7Bhpb;_;[^"]+"/, '')
        .replace(/\/goto\?url=[A-Za-z0-9_-]+/g, entry[17]);
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: `<div id="rso">${webRoot}</div>`,
        wjd: { [capture.webEntryKey]: entry },
    });
    for (const key of Object.keys(h.window.W_jd)) h.window.W_jd[key] = [];
    await settle(h);

    assert.equal(proxyOf(h.document.querySelector('#rso > .Ww4FFb')).href, 'https://reddit.com/r/castiron/');
    h.close();
});

test('name-only result with no page-revealed destination is released to uBlacklist, not held for the bridge', async () => {
    const h = createHarness({ html: '<div id="rso"></div>', userAgent: MOBILE_UA });
    await settle(h);
    h.document.documentElement.setAttribute('data-ub-hide-blocked-results', '1');

    const holder = h.document.createElement('div');
    holder.innerHTML = organicCard({ id: 'late', goto: '/goto?url=late-name-only', site: 'Serious Eats · Forum' });
    h.document.getElementById('rso').appendChild(holder.firstElementChild);
    await settleBatch(h);

    const root = h.document.getElementById('late');
    assert.equal(proxyOf(root), null, 'nothing on the page reveals this destination');
    assert.equal(hasPendingAttribute(h.document), false);
    assert.notEqual(
        h.window.getComputedStyle(root).display,
        'none',
        'an unresolved result is visible even if uBlacklist never marks a URL-less root',
    );

    root.setAttribute('data-ub-result', '1');
    assert.notEqual(h.window.getComputedStyle(root).display, 'none');
    root.setAttribute('data-ub-block', '1');
    assert.equal(h.window.getComputedStyle(root).display, 'none', 'uBlacklist can still hide it');
    assert.deepEqual(h.requests, []);
    h.close();
});

// A thread card (probe2 in the code review): an outer firewall root 1200 px
// tall whose post and answers each link through their own /goto token.
const THREAD_CARD = '<div id="rso"><div id="outer" class="Ww4FFb vt6azd">' +
    '<div id="post"><a href="/goto?url=thread-post"><div role="heading" aria-level="3">Which pan is best?</div>' +
    '<div>Serious Eats&nbsp;·&nbsp;Forum</div></a><div>The original post asks about pans.</div></div>' +
    '<div id="answer-1"><a href="/goto?url=thread-answer-1">First answer with enough text</a></div>' +
    '<div id="answer-2"><a href="/goto?url=thread-answer-2">Second answer with enough text</a></div>' +
    '</div></div>';
const THREAD_SIZES = { outer: 1200, post: 200, 'answer-1': 100, 'answer-2': 100 };

test('a later card stays quarantined until its inline data resolves it, never released first', async () => {
    const h = createHarness({ userAgent: MOBILE_UA, html: '<div id="rso"></div>' });
    await settle(h);

    const rso = h.document.getElementById('rso');
    const holder = h.document.createElement('div');
    holder.innerHTML = capture.webRoot;
    const card = holder.firstElementChild;
    rso.appendChild(card);
    await frames(h);
    h.tick(3000);
    assert.equal(card.hasAttribute('data-ub-google-bridge-unresolved'), false, 'its entry has not arrived');
    assert.equal(card.getAttribute('data-ub-google-bridge-quarantine'), '1');
    assert.equal(h.window.getComputedStyle(card).display, 'none');

    const data = h.document.createElement('div');
    data.innerHTML = inlineDataScript(capture.entries);
    rso.appendChild(data);
    await settle(h);

    assert.equal(proxyOf(card).href, 'https://reddit.com/r/castiron/');
    assert.equal(proxyOf(card).parentElement.getAttribute('data-ub-google-bridge-inferred'), 'inline-data-path');
    assert.equal(card.hasAttribute('data-ub-google-bridge-unresolved'), false);
    assert.equal(h.window.getComputedStyle(card).display, 'none', 'resolved, so it waits for uBlacklist');
    h.close();
});

test('an unresolvable card is released once no data can come for it, and by the 4 s cap', async () => {
    // Its own entry processed with no destination: released at once.
    const entry = new Array(33).fill(null);
    entry[17] = '/goto?url=q3-entry';
    entry[30] = ['Serious Eats', 'MSAF - SRP'];
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: '<div id="rso">' +
            organicCard({ id: 'with-entry', goto: '/goto?url=q3-entry', site: 'Serious Eats · Forum', meta: 'Pans', entryKey: 'q3' }) +
            `</div>${inlineDataScript({ q3: entry })}`,
    });
    await frames(h, 3);
    const withEntry = h.document.getElementById('with-entry');
    assert.notEqual(h.window.getComputedStyle(withEntry).display, 'none', 'released as soon as its entry gave nothing');

    // No entry key: released 500 ms after the later of load and first sight.
    const rso = h.document.getElementById('rso');
    const holder = h.document.createElement('div');
    holder.innerHTML = organicCard({ id: 'no-entry', goto: '/goto?url=q3-no-entry', site: 'Serious Eats · Forum', meta: 'Pans' });
    rso.appendChild(holder.firstElementChild);
    await frames(h);
    const noEntry = h.document.getElementById('no-entry');
    h.tick(499);
    assert.equal(h.window.getComputedStyle(noEntry).display, 'none');
    h.tick(1);
    assert.notEqual(h.window.getComputedStyle(noEntry).display, 'none', 'released 500 ms after first sight');

    // An entry key whose entry never arrives: the 4 s cap.
    holder.innerHTML = organicCard({ id: 'capped', goto: '/goto?url=q4-capped', site: 'Serious Eats · Forum', meta: 'Pans', entryKey: 'never' });
    rso.appendChild(holder.firstElementChild);
    await frames(h);
    const capped = h.document.getElementById('capped');
    h.tick(3999);
    assert.equal(h.window.getComputedStyle(capped).display, 'none');
    h.tick(1);
    assert.notEqual(h.window.getComputedStyle(capped).display, 'none', 'nothing stays hidden for good');
    h.close();
});

test('uBlacklist marks a /goto card first, then its data resolves it to a blocked host: the card is never visible', async () => {
    const h = createHarness({ userAgent: MOBILE_UA, html: '<div id="rso"></div>' });
    await settle(h);
    installFakeUBlacklist(h, { blocked: ['reddit.com'] });

    const holder = h.document.createElement('div');
    holder.innerHTML = capture.webRoot;
    const card = holder.firstElementChild;
    const watch = watchVisible(h, card);
    const rso = h.document.getElementById('rso');
    rso.appendChild(card);
    await frames(h, 3);
    assert.equal(card.getAttribute('data-ub-result'), '1', 'uBlacklist judged the /goto href (no URL)');

    const data = h.document.createElement('div');
    data.innerHTML = inlineDataScript(capture.entries);
    rso.appendChild(data);
    await settle(h);
    h.tick(5000);
    await frames(h, 3);
    watch.stop();

    assert.equal(proxyOf(card).href, 'https://reddit.com/r/castiron/');
    assert.equal(card.getAttribute('data-ub-block'), '1');
    assert.equal(watch.everVisible(), false, 'a blocked card must never show');
    assert.equal(card.hasAttribute('data-ub-google-bridge-exposed'), false);
    h.close();
});

test('unresolved News-tab and Top stories cards are released whether or not uBlacklist marks them', async () => {
    const newsTab = createHarness({
        url: 'https://www.google.com/search?q=intel+14a&tbm=nws',
        userAgent: MOBILE_UA,
        html: '<div id="rso"><div id="news" data-news-cluster-id="c1">' +
            '<a href="/goto?url=news-unresolved"><div>CBC News</div>' +
            '<div role="heading" aria-level="3">Story</div></a></div></div>',
    });
    await settle(newsTab);
    const card = newsTab.document.getElementById('news');
    assert.equal(hasPendingAttribute(newsTab.document), false);
    assert.notEqual(newsTab.window.getComputedStyle(card).display, 'none');
    newsTab.document.documentElement.setAttribute('data-ub-hide-blocked-results', '1');
    card.setAttribute('data-ub-result', '1');
    card.setAttribute('data-ub-block', '1');
    assert.equal(newsTab.window.getComputedStyle(card).display, 'none');
    newsTab.close();

    const allTab = createHarness({
        userAgent: MOBILE_UA,
        html: '<div id="rso"><div id="story" data-news-cluster-id="top-1">' +
            '<a href="/goto?url=top-story-unresolved"><div>CBC News</div>' +
            '<div role="heading" aria-level="3">Top story</div></a></div></div>',
    });
    await settle(allTab);
    const story = allTab.document.getElementById('story');
    assert.equal(proxyOf(story), null);
    assert.equal(hasPendingAttribute(allTab.document), false);
    assert.notEqual(
        allTab.window.getComputedStyle(story).display,
        'none',
        'the Top stories SERPINFO rule reads only the bridge proxy, so uBlacklist may never mark this card',
    );
    assert.deepEqual(allTab.requests, []);
    allTab.close();
});

test('a site name learned from a cited card on the same page bridges name-only cards of that site', async () => {
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: '<div id="rso">' +
            organicCard({ id: 'name-only', goto: '/goto?url=massimo-name-only', site: 'Massimo Dutti', meta: 'Leather jackets' }) +
            organicCard({ id: 'cited', goto: '/goto?url=massimo-cited', site: 'Massimo Dutti', meta: 'https://www.massimodutti.com › ca › men' }) +
            '</div>',
    });
    await settle(h);

    const cited = h.document.getElementById('cited');
    const nameOnly = h.document.getElementById('name-only');
    assert.equal(proxyOf(cited).href, 'https://www.massimodutti.com/');
    assert.ok(proxyOf(nameOnly), 'a name-only card earlier on the page is bridged once the name is learned');
    assert.equal(proxyOf(nameOnly).href, 'https://massimodutti.com/');
    assert.equal(proxyOf(nameOnly).parentElement.getAttribute('data-ub-google-bridge-inferred'), 'site-name');
    assert.equal(
        h.window.getComputedStyle(nameOnly).display,
        'none',
        'a bridged name-only card waits for uBlacklist like any other bridged result',
    );
    nameOnly.setAttribute('data-ub-result', '1');
    assert.notEqual(h.window.getComputedStyle(nameOnly).display, 'none');
    assert.deepEqual(learned(h), { 'massimo dutti': 'https://massimodutti.com' });

    const holder = h.document.createElement('div');
    holder.innerHTML = organicCard({ id: 'more', goto: '/goto?url=massimo-more', site: 'Massimo Dutti', meta: 'Coats' });
    h.document.getElementById('rso').appendChild(holder.firstElementChild);
    await settleBatch(h);
    assert.equal(proxyOf(h.document.getElementById('more')).href, 'https://massimodutti.com/');
    assert.equal(hasPendingAttribute(h.document), false);
    assert.deepEqual(h.requests, []);
    h.close();
});

test('learned site names stay on their page; listed names resolve from the built-in list on any page', async () => {
    const storage = createStorage();
    const first = createHarness({
        storage,
        userAgent: MOBILE_UA,
        html: '<div id="rso">' +
            organicCard({ id: 'cited', goto: '/goto?url=first-cited', site: 'Serious Eats', meta: 'https://www.seriouseats.com › pans' }) +
            '</div>',
    });
    await settle(first);
    assert.deepEqual(learned(first), { 'serious eats': 'https://seriouseats.com' });
    first.close();

    const second = createHarness({
        storage,
        userAgent: MOBILE_UA,
        html: '<div id="rso">' +
            organicCard({ id: 'reddit', goto: '/goto?url=reddit-name-only', site: 'Reddit · r/castiron' }) +
            organicCard({ id: 'instagram', goto: '/goto?url=instagram-name-only', site: 'Instagram · taylorswift', meta: 'Taylor Swift (@taylorswift)' }) +
            organicCard({ id: 'unknown', goto: '/goto?url=unknown-name-only', site: 'Serious Eats', meta: 'Recipes' }) +
            '</div>',
    });
    await settle(second);

    const reddit = proxyOf(second.document.getElementById('reddit'));
    assert.equal(reddit.href, 'https://reddit.com/r/castiron/');
    assert.equal(reddit.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'site-list-path');
    const instagram = proxyOf(second.document.getElementById('instagram'));
    assert.equal(instagram.href, 'https://instagram.com/taylorswift/', 'an Instagram username qualifier is the profile path');
    assert.equal(instagram.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'site-list-path');
    const unknown = second.document.getElementById('unknown');
    assert.equal(proxyOf(unknown), null, 'nothing learned on the first page carries over');
    assert.notEqual(second.window.getComputedStyle(unknown).display, 'none');
    assert.deepEqual([...storage.values.keys()], [], 'nothing is stored');
    assert.deepEqual(second.requests, []);
    second.close();
});

test('the bridge gives a name-only YouTube card a host that a youtube.com whole-site rule matches', async () => {
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: '<div id="rso">' +
            '<div class="Ww4FFb vt6azd"><a class="zReHs" href="https://m.youtube.com/watch?v=one">YouTube · Vacuum Wars</a></div>' +
            organicCard({ id: 'youtube-name-only', goto: '/goto?url=youtube-name-only', site: 'YouTube · Taylor Swift', meta: '2 years ago' }) +
            '</div>',
    });
    await settle(h);

    const href = proxyOf(h.document.getElementById('youtube-name-only')).href;
    assert.equal(href, 'https://youtube.com/');
    assert.equal(matchesUBlacklistPattern('*://*.youtube.com/*', href), true);
    assert.equal(matchesUBlacklistPattern('*://www.youtube.com/*', href), false, 'exact www. host rules do not match inferred hosts');
    h.close();
});


const social = require('../fixtures/google-mobile-social-cards.json');

test('captured profile card takes its host from the thumbnail alt and its Instagram username as the path', async () => {
    const h = createHarness({
        userAgent: MOBILE_UA,
        url: 'https://www.google.com/search?q=taylor+swift',
        html: `<div id="rso">${social.profileRoot}</div>`,
    });
    await settle(h);

    const root = h.document.querySelector('#rso > .Ww4FFb');
    const proxy = proxyOf(root);
    assert.ok(proxy, 'the alt "taylor swift from www.instagram.com" names the host');
    assert.equal(proxy.href, 'https://instagram.com/taylorswift/');
    assert.equal(proxy.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'page-host-path');
    assert.deepEqual(learned(h), {}, 'a known site name is never learned');
    assert.equal(h.window.getComputedStyle(root).display, 'none', 'bridged, so it waits for uBlacklist');
    assert.deepEqual(h.requests, []);
    h.close();
});

test('captured video result uses its data-curl destination exactly', async () => {
    const h = createHarness({ userAgent: MOBILE_UA, html: `<div id="rso">${social.videoRoot}</div>` });
    await settle(h);

    const root = h.document.querySelector('#rso > .sHEJob');
    const proxy = proxyOf(root);
    assert.ok(proxy);
    assert.equal(proxy.href, 'https://www.youtube.com/watch?v=X-i7bPSbbQ0', 'the full URL, so path rules match');
    assert.equal(proxy.parentElement.hasAttribute('data-ub-google-bridge-inferred'), false);
    assert.deepEqual(learned(h), {}, 'a known site name is never learned');
    assert.deepEqual(h.requests, []);
    h.close();
});

test('the built-in site list resolves listed social sites as a last resort, with certain handle paths only', async () => {
    const cards = [
        ['x-handle', 'X · @taylorswift13', 'https://x.com/taylorswift13', 'site-list-path'],
        ['x-name', 'X · Taylor Swift', 'https://x.com/', 'site-list'],
        ['tiktok-handle', 'TikTok · @taylorswift', 'https://tiktok.com/@taylorswift', 'site-list-path'],
        ['tiktok-name', 'TikTok · Taylor Swift', 'https://tiktok.com/', 'site-list'],
        ['instagram-handle', 'Instagram · taylorswift', 'https://instagram.com/taylorswift/', 'site-list-path'],
        ['instagram-name', 'Instagram · NASA', 'https://instagram.com/', 'site-list'],
        ['facebook', 'Facebook · Taylor Swift', 'https://facebook.com/', 'site-list'],
        ['youtube', 'YouTube · NASA', 'https://youtube.com/', 'site-list'],
        ['linkedin', 'LinkedIn · NASA', 'https://linkedin.com/', 'site-list'],
        ['pinterest', 'Pinterest · Recipes', 'https://pinterest.com/', 'site-list'],
        ['threads', 'Threads · taylorswift', 'https://threads.com/', 'site-list'],
        ['reddit', 'Reddit · r/castiron', 'https://reddit.com/r/castiron/', 'site-list-path'],
        ['unlisted', 'Serious Eats · Forum', null, null],
    ];
    const storage = createStorage();
    const h = createHarness({
        userAgent: MOBILE_UA,
        storage,
        html: '<div id="rso">' +
            cards.map(([id, site]) => organicCard({ id, goto: `/goto?url=list-${id}`, site, meta: '1M+ followers' })).join('') +
            '</div>',
    });
    await settle(h);

    for (const [id, , href, source] of cards) {
        const proxy = proxyOf(h.document.getElementById(id));
        assert.equal(proxy ? proxy.href : null, href, id);
        if (proxy) assert.equal(proxy.parentElement.getAttribute('data-ub-google-bridge-inferred'), source, id);
    }
    assert.notEqual(h.window.getComputedStyle(h.document.getElementById('unlisted')).display, 'none');
    assert.deepEqual(learned(h), {}, 'list hosts are not learned');
    assert.deepEqual(h.requests, []);
    h.close();
});

// One card of the mobile "Discussions and forums" module, as served to the
// signed-out iPhone on 2026-11-07 (q=breaking bad; classes and structure kept,
// tokens masked). The card names its site only; the page holds no URL for it.
function discussionsCard({ id, token, site, meta }) {
    return `<div id="${id}" class="xYkm8c uRG8ge sjVJQd dya7x"><div class="KsV9Jb cS7M8 roMIYb h373nd">` +
        '<div><div class="dnXCYb"><div class="JlqpRe"><span class="JGD2rd JCzEY tNxQIb"><div>' +
        `<a class="KYg7td" href="/goto?url=${token}" ping="/url?sa=t&amp;source=web&amp;url=${token}">` +
        '<div class="vxfsIc tNxQIb"><div class="j29v2b" aria-level="3" role="heading">' +
        '<div class="hyYc0c" role="link">Result title</div></div>' +
        '<div class="K4ETW"><div><div class="iDBaYb"><div class="d6R6kf"><div><div class="oRVWZ Vwoesf" aria-hidden="true">' +
        '<img class="XNo5Ab" src="data:image/png;base64,iVBORw0KGgo=" alt=""></div></div></div>' +
        `<div class="LbKnXb J0EDnf DMUiif"><div class="R8BTeb q8U8x LJEGod">${site}<span class="B2BpC">&nbsp;·&nbsp;</span></div>` +
        `<div class="xuPcX yUTMj OSrXXb al4kQ"><span class="WUQ0De">${meta}</span></div></div>` +
        '</div></div></div></div></a></div></span></div></div></div>' +
        '<div class="w9zMP XNfAUb" jsdata="M2v9If;_;masked-module-entry"></div>' +
        '</div></div>';
}

test('a name-only Quora card in Discussions and forums takes quora.com from the built-in list', async () => {
    // Regression 2026-11-07: the card was released with no destination, so the
    // owner's uBlacklist rule for Quora could not hide it.
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: '<div id="rso"><div id="forums" class="Ww4FFb vt6azd">' +
            discussionsCard({ id: 'reddit-card', token: 'discussions-reddit', site: 'Reddit', meta: 'r/AskReddit' }) +
            discussionsCard({ id: 'quora-card', token: 'discussions-quora', site: 'Quora', meta: '60+ answers' }) +
            '</div></div>',
    });
    await settle(h);

    const quora = proxyOf(h.document.getElementById('quora-card'));
    assert.ok(quora, 'the Quora card gets a proxy');
    assert.equal(quora.href, 'https://quora.com/');
    assert.equal(quora.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'site-list');
    assert.ok(matchesUBlacklistPattern('*://*.quora.com/*', quora.href), 'a whole-site Quora rule matches it');
    assert.equal(h.document.getElementById('quora-card').hasAttribute('data-ub-google-bridge-unresolved'), false);
    assert.equal(proxyOf(h.document.getElementById('reddit-card')).href, 'https://reddit.com/');
    assert.deepEqual(learned(h), {}, 'list hosts are not learned');
    assert.deepEqual(h.requests, []);
    h.close();
});

test('a name-only Substack web result takes substack.com from the built-in list', async () => {
    // Regression 2026-11-07 (q=intel 14a pdk 0.9 substack): five
    // "Substack · <publication>" results were released with no destination.
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: '<div id="rso">' +
            organicCard({ id: 'substack', goto: '/goto?url=substack-name-only', site: 'Substack · Musings from BluBird Capital', meta: '3 likes · 1 month ago' }) +
            '</div>',
    });
    await settle(h);

    const proxy = proxyOf(h.document.getElementById('substack'));
    assert.ok(proxy, 'the Substack card gets a proxy');
    assert.equal(proxy.href, 'https://substack.com/');
    assert.equal(proxy.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'site-list');
    assert.ok(matchesUBlacklistPattern('*://*.substack.com/*', proxy.href), 'a whole-site Substack rule matches it');
    assert.deepEqual(h.requests, []);
    h.close();
});

const mislabelled = require('../fixtures/google-mobile-mislabelled-site.json');

test('a Facebook video that Google labels with its own title takes facebook.com from the site icon in its data', async () => {
    // Regression 2026-12-27: the card and its data never name Facebook, so it
    // was released past the owner's uBlacklist rule.
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: `<div id="rso">${mislabelled.facebookRoot}</div>` +
            inlineDataScript({ [mislabelled.facebookEntryKey]: mislabelled.facebookEntry }),
    });
    await settle(h);

    const root = h.document.querySelector('#rso > .sHEJob');
    const proxy = proxyOf(root);
    assert.ok(proxy, 'the icon identifies the site');
    assert.equal(proxy.href, 'https://facebook.com/');
    assert.equal(proxy.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'site-icon');
    assert.ok(matchesUBlacklistPattern('*://*.facebook.com/*', proxy.href), 'a whole-site Facebook rule matches it');
    assert.equal(root.hasAttribute('data-ub-google-bridge-unresolved'), false);
    assert.deepEqual(learned(h), {}, 'the title is not learned as a site name');
    assert.deepEqual(h.requests, []);
    h.close();
});

test('a qualifier after a title is not read as a handle of the site the icon names', async () => {
    const entry = Array(32).fill(null);
    entry[31] = ['Moon base tour', 'Snippet', 'Moon base tour', mislabelled.instagramIcon];
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: '<div id="rso">' +
            organicCard({ id: 'reel', goto: '/goto?url=icon-instagram', site: 'Moon base tour · yesterday', meta: '1K+ likes', entryKey: 'icon-instagram-entry' }) +
            `</div>${inlineDataScript({ 'icon-instagram-entry': entry })}`,
    });
    await settle(h);

    assert.equal(proxyOf(h.document.getElementById('reel'))?.href, 'https://instagram.com/');
    h.close();
});

test('a Videos tab card gives its site name although its video length comes first', async () => {
    // Regression 2026-12-27: "1:58" was read as the site name, so correctly
    // named YouTube, Facebook and Reddit videos were released.
    const h = createHarness({
        userAgent: MOBILE_UA,
        url: 'https://www.google.com/search?q=bridge-regression&udm=7',
        // An entry without an icon, so only the shown name can identify the site.
        html: `<div id="rso">${mislabelled.videosTabRoot}</div>` +
            inlineDataScript({ b4Axa4GPK67hruEP49LemQI13: ['entry'] }),
    });
    await settle(h);

    const proxy = proxyOf(h.document.querySelector('#rso > .Ww4FFb'));
    assert.equal(proxy?.href, 'https://reddit.com/');
    assert.equal(proxy.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'site-list');
    h.close();
});

test('a blocked video with key moments is never released before its title link is read', async () => {
    // Found live 2026-12-27: the card's first link, its thumbnail, says
    // nothing about the site while the card holds key-moment links too.
    const h = createHarness({
        userAgent: MOBILE_UA,
        url: 'https://www.google.com/search?q=bridge-regression&udm=7',
        html: `<div id="rso"></div>${inlineDataScript({ b4Axa4GPK67hruEP49LemQI13: ['entry'] })}`,
    });
    installFakeUBlacklist(h, { blocked: ['reddit.com'] });
    await settle(h);

    const holder = h.document.createElement('div');
    holder.innerHTML = mislabelled.videosTabRoot.replace(/<\/div>$/, '<a href="/goto?url=key-moment">From 00:37</a></div>');
    const root = holder.firstElementChild;
    h.document.getElementById('rso').append(root);
    await settleBatch(h);

    assert.equal(proxyOf(root)?.href, 'https://reddit.com/');
    assert.equal(root.getAttribute('data-ub-block'), '1');
    assert.equal(root.hasAttribute('data-ub-google-bridge-exposed'), false);
    h.close();
});

test('page data beats the site list, and lookalike or short-name hosts never teach or override a listed name', async () => {
    const h = createHarness({
        userAgent: MOBILE_UA,
        url: 'https://www.google.com/search?q=nasa',
        html: '<div id="rso">' +
            organicCard({ id: 'viewer', goto: '/goto?url=order-viewer', site: 'Instagram · nasa', meta: 'https://www.instagram-viewer.net › u › nasa' }) +
            organicCard({ id: 'netflix', goto: '/goto?url=order-netflix', site: 'X', meta: 'https://www.netflix.com › title' }) +
            organicCard({ id: 'mirror', goto: '/goto?url=order-mirror', site: 'Serious Eats', meta: 'https://www.seriouseats-mirror.net › pans' }) +
            organicCard({ id: 'instagram', goto: '/goto?url=order-instagram', site: 'Instagram · taylorswift', meta: 'Profile' }) +
            organicCard({ id: 'x', goto: '/goto?url=order-x', site: 'X · @nasa', meta: 'Posts' }) +
            organicCard({ id: 'eats', goto: '/goto?url=order-eats', site: 'Serious Eats', meta: 'Recipes' }) +
            organicCard({ id: 'thumb', goto: '/goto?url=order-thumb', site: 'Instagram · nasa', meta: 'Profile', thumbAlt: 'nasa from www.instagram.com' }) +
            '</div>',
    });
    await settle(h);

    assert.equal(proxyOf(h.document.getElementById('instagram')).href, 'https://instagram.com/taylorswift/');
    assert.equal(proxyOf(h.document.getElementById('x')).href, 'https://x.com/nasa');
    assert.equal(proxyOf(h.document.getElementById('eats')), null, 'a lookalike host teaches nothing');
    const thumb = proxyOf(h.document.getElementById('thumb'));
    assert.equal(thumb.href, 'https://instagram.com/nasa/');
    assert.equal(thumb.parentElement.getAttribute('data-ub-google-bridge-inferred'), 'page-host-path', 'page data first');
    assert.deepEqual(learned(h), {});
    h.close();
});

test('mobile opaque result uses its displayed destination URL without any request', async () => {
    const goto = '/goto?url=opaque-massimo-displayed-url';
    let attempts = 0;
    const h = createHarness({
        html:
            '<div id="massimo-displayed" class="Ww4FFb vt6azd">' +
            `<a class="UBFage" href="${goto}"><span>Massimo Dutti</span><span>https://www.massimodutti.com</span><h3>Men\'s Leather Jackets</h3></a>` +
            '</div>',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Mobile',
        gmRequest() {
            attempts += 1;
            return { abort() {} };
        },
    });

    await new Promise((resolve) => setTimeout(resolve, 40));

    const root = h.document.getElementById('massimo-displayed');
    const proxy = root.querySelector(':scope > [data-ub-google-source-proxy] a');
    assert.ok(proxy, 'visible result URL should bridge the result without waiting for /goto resolution');
    assert.equal(proxy.href, 'https://www.massimodutti.com/');
    assert.equal(h.api.resolveGoto(goto), 'https://www.massimodutti.com/');
    assert.equal(attempts, 0, 'the bridge makes no request when the displayed destination is available');
    h.close();
});


test('opaque result does not mistake a snippet URL for the displayed destination', async () => {
    const goto = '/goto?url=opaque-reddit-snippet-url';
    const h = createHarness({
        html:
            '<div id="reddit-snippet" class="Ww4FFb vt6azd">' +
            `<a class="UBFage" href="${goto}"><h3>Reddit</h3><span>Discussion mentions https://www.massimodutti.com in the comments</span></a>` +
            '</div>',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Mobile',
        gmRequest() {
            return { abort() {} };
        },
    });

    await new Promise((resolve) => setTimeout(resolve, 40));

    const root = h.document.getElementById('reddit-snippet');
    assert.equal(root.querySelector(':scope > [data-ub-google-source-proxy] a'), null);
    assert.equal(h.api.resolveGoto(goto), '');
    h.close();
});

test('metadata mapping still resolves a result after Google replaces the original opaque link', async () => {
    const goto = '/goto?url=opaque-massimo-detached-metadata';
    const target = 'https://www.massimodutti.com/ca/men/jackets/leather-n1375';
    const h = createHarness({
        html:
            '<div id="massimo-detached-metadata" class="Ww4FFb vt6azd">' +
            `<a id="massimo-detached-metadata-link" class="UBFage" href="${goto}">Massimo Dutti · Leather jacket</a>` +
            '</div>',
    });

    const root = h.document.getElementById('massimo-detached-metadata');
    h.document.getElementById('massimo-detached-metadata-link').remove();

    h.window.dispatchEvent(new h.window.CustomEvent('__UB_GOOGLE_WJD_UPDATE__', {
        detail: JSON.stringify(mapping(goto, target)),
    }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    const proxy = root.querySelector(':scope > [data-ub-google-source-proxy] a');
    assert.ok(proxy, 'the still-connected result root should receive metadata resolution after anchor replacement');
    assert.equal(proxy.href, target);

    h.close();
});

test('direct mobile-style subreddit result with unsupported anchor class gets exact-path proxy', () => {
    const target = 'https://www.reddit.com/r/breakingbad/';
    const h = createHarness({
        html:
            '<div id="rso"><div class="MjjYud">' +
            '<div id="reddit" class="Ww4FFb vt6azd">' +
            '<a class="UBFage" href="https://www.reddit.com/">Reddit</a>' +
            '<a class="zReHs" href="' + target + '">' +
            'Reddit · r/breakingbad 3M+ followers r/breakingbad</a>' +
            '</div></div></div>',
    });

    const root = h.document.getElementById('reddit');
    const proxy = root.querySelector(':scope > [data-ub-google-source-proxy="direct"] a');
    assert.ok(proxy, 'unsupported direct Google anchor should receive a uBlacklist-readable proxy');
    assert.equal(proxy.href, target);
    assert.equal(root.getAttribute('data-ub-google-bridge-root'), '1');
    h.close();
});

test('late href mutation on an unsupported Google anchor is bridged immediately', async () => {
    const target = 'https://www.quora.com/What-is-kombucha';
    const h = createHarness({
        html:
            '<div id="result" class="Ww4FFb vt6azd">' +
            '<a id="late-link" class="zReHs">Quora · What is kombucha?</a>' +
            '</div>',
    });

    const link = h.document.getElementById('late-link');
    link.setAttribute('href', target);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const root = h.document.getElementById('result');
    const proxy = root.querySelector(':scope > [data-ub-google-source-proxy="direct"] a');
    assert.ok(proxy, 'href mutation should trigger the bridge without waiting for unrelated DOM changes');
    assert.equal(proxy.href, target);
    assert.equal(root.getAttribute('data-ub-google-bridge-root'), '1');
    h.close();
});

// 2026-11-07 iPhone Safari (q=Intel 14a): Google groups more results from one
// site under the first one. Tapping a grouped result makes Google write its
// /goto href again; the bridge must keep the root it gave that link at first
// sight (the card, chosen before layout), not quarantine the grouped results'
// block, which moved the page under the finger and opened the next result.
test('a tap that rewrites a grouped result\'s href never hides the grouped results', async () => {
    const h = createHarness({
        html:
            '<div id="card" class="Ww4FFb vt6azd">' +
            '<a class="UBFage" href="/goto?url=grouped-main">' +
            '<div role="heading" aria-level="3">Intel expects 14A to be within 5%</div></a>' +
            '<div id="grouped" class="kb0PBd cvP2Ce">' +
            '<a id="grouped-one" class="ngTNl ggLgoc" href="/goto?url=grouped-one">' +
            '<div>Intel 14A Yields Hit Impressive Milestone</div><span>r/hardware · 30+ comments · 4mo</span></a>' +
            '<a id="grouped-two" class="ngTNl ggLgoc" href="/goto?url=grouped-two">' +
            '<div>Intel 14A Node Trials Signal Confidence</div><span>r/hardware · 60+ comments · 11mo</span></a>' +
            '</div></div>' +
            '<div id="next" class="Ww4FFb vt6azd">' +
            '<a class="UBFage" href="https://hwbusters.com/cpu/intel-14a"><h3>Hardware Busters</h3></a></div>',
        wjd: mapping('/goto?url=grouped-main', 'https://www.reddit.com/r/hardware/comments/abc/intel_14a/'),
        userAgent: MOBILE_UA,
    });
    installFakeUBlacklist(h);
    await settle(h);
    const grouped = h.document.getElementById('grouped');
    const link = h.document.getElementById('grouped-one');
    assert.equal(link.checkVisibility(), true, 'grouped results are shown before the tap');

    // Layout now exists: the grouped block alone is a plausible result root.
    const sizes = { card: 800, grouped: 150 };
    h.window.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
        const height = sizes[this.id] ?? 20;
        return { x: 0, y: 0, top: 0, left: 0, width: h.window.innerWidth, height, right: h.window.innerWidth, bottom: height };
    };
    const seen = [];
    const sample = () => seen.push(link.checkVisibility());
    const observer = new h.window.MutationObserver(sample);
    observer.observe(h.document.documentElement, { attributes: true, childList: true, subtree: true });

    link.setAttribute('href', link.getAttribute('href'));
    await settle(h);
    observer.disconnect();

    assert.ok(seen.length > 0);
    assert.deepEqual(seen.filter((visible) => !visible), [], 'a grouped result must never be hidden by its own tap');
    assert.equal(grouped.hasAttribute('data-ub-google-bridge-quarantine'), false);
    h.close();
});


test('YouTube Music keeps its exact host when exposed to uBlacklist', () => {
    const target = 'https://music.youtube.com/playlist?list=spatial-audio';
    const h = createHarness({
        html:
            '<div id="rso"><div class="MjjYud">' +
            '<div id="youtube-music" class="Ww4FFb vt6azd">' +
            '<a class="zReHs" href="' + target + '">YouTube Music · SpatialAudio</a>' +
            '</div></div></div>',
    });

    const root = h.document.getElementById('youtube-music');
    const proxy = root.querySelector(':scope > [data-ub-google-source-proxy="direct"] a');
    assert.ok(proxy, 'YouTube Music should receive a uBlacklist-readable exact-destination proxy');
    assert.equal(proxy.href, target);
    assert.equal(new URL(proxy.href).hostname, 'music.youtube.com');
    assert.equal(root.getAttribute('data-ub-google-bridge-root'), '1');
    h.close();
});

// Shaped from the 2026-10-30 iPhone Safari capture (q=taylor swift,
// overblock-capture/suite1 and skeleton1): one div.MjjYud.vt6azd holds an
// image strip, the Wikipedia Overview (its links are /goto), and card 31,
// div.MPG0Z.ycw3p.vt6azd, which holds an Instagram social-media post and a
// YouTube VisualDigestVideoResult whose data-curl is the video's URL.
const DIGEST_CONTAINER =
    '<div id="rso"><div id="container" class="MjjYud vt6azd">' +
    '<div class="pxiwBd"><div><div><div id="digest" class="A8fnoc">' +
    '<div class="QejDDf"><div role="listitem"><div class="Wa1sKc PZPZlf" data-attrid="VisualDigestImageResult">' +
    '<div role="button"><img alt="Image of Taylor Swift" src="data:image/gif;base64,AA=="></div></div></div></div>' +
    '<div id="overview" class="ycw3p"><div class="w5mTAe"><div class="otSzTe">' +
    '<div class="ISATce PZPZlf" data-attrid="VisualDigestDescription">' +
    '<a class="Q7PwXb" href="/goto?url=wiki-overview"></a><div><span>Overview</span></div>' +
    '<div><span>Taylor Alison Swift is an American singer-songwriter.</span>' +
    '<a class="y171A" href="/goto?url=wiki-overview"><span>Wikipedia</span></a></div>' +
    '</div></div></div></div>' +
    '<div id="card31" class="MPG0Z ycw3p vt6azd">' +
    '<div class="w5mTAe"><div class="otSzTe">' +
    '<div id="social" class="LLmfxc PZPZlf" data-attrid="VisualDigestSocialMediaResult">' +
    '<a id="social-link" class="eSSLee" href="/goto?url=insta-post"></a>' +
    '<div><img alt="Social Media Result Image" src="data:image/gif;base64,AA==">' +
    '<div><span>@taylorswift</span></div><div class="BAMmIc">Instagram</div>' +
    '<div>A night at the museum I will never forget!</div><span>1 week ago</span></div>' +
    '</div></div></div>' +
    '<div class="w5mTAe"><div class="otSzTe">' +
    '<div id="video" class="PZPZlf OEq5Le vt6azd" data-attrid="VisualDigestVideoResult">' +
    '<div class="WVV5ke" data-curl="https://www.youtube.com/watch?v=49wwwfz59rc" ' +
    'data-surl="https://www.youtube.com/watch?v=49wwwfz59rc"><div role="button"><span>56:23</span></div></div>' +
    '<div class="ObbMBf"><a id="video-link" class="rIRoqf" href="/goto?url=yt-video">' +
    '<span>Swiftologist</span><span>Taylor Swift Is Giving Us Everything</span></a></div>' +
    '</div></div></div>' +
    '</div>' +
    '</div></div></div></div>' +
    '</div></div>';

// Shaped from the same run's web case (q=ipad review): a Videos carousel
// div.vtSz8d.Ww4FFb.vt6azd holding three video results, each its own root.
function videoCarousel(videos) {
    return '<div id="rso"><div class="MjjYud"><div id="carousel" class="vtSz8d Ww4FFb vt6azd">' +
        '<div id="carousel-header"><span>Videos</span></div>' +
        videos.map(({ id, url, title }) =>
            `<div id="${id}" class="vt6azd"><a class="zReHs" href="${url}">` +
            `<div role="heading" aria-level="3">${title}</div></a><span>YouTube · Channel</span></div>`).join('') +
        '</div></div></div>';
}

function shownThroughAncestors(h, el) {
    for (let node = el; node; node = node.parentElement) {
        if (h.window.getComputedStyle(node).display === 'none') return false;
    }
    return true;
}

// The toolkit's live over-broad check: every outermost uBlacklist-blocked
// element holds at most one disjoint result.
function overBroadBlocks(h) {
    const RESULT_SEL = '.vt6azd,.Ww4FFb,[data-news-cluster-id],[data-ub-result],[data-ub-google-bridge-root]';
    return [...h.document.querySelectorAll('[data-ub-block]')]
        .filter((el) => !el.parentElement?.closest('[data-ub-block]'))
        .filter((el) => [...el.querySelectorAll(RESULT_SEL)].filter((root) => {
            const above = root.parentElement?.closest(RESULT_SEL);
            return !above || above === el || !el.contains(above);
        }).length > 1)
        .map((el) => el.id || el.className);
}

async function settleAll(h) {
    await settle(h);
    h.tick(4500);
    await settle(h);
}

const TAYLOR_URL = 'https://www.google.com/search?q=taylor+swift';

test('a multi-result digest container never becomes a bridge root or proxy owner, so a blocked video hides only itself', async () => {
    const h = createHarness({ userAgent: MOBILE_UA, html: DIGEST_CONTAINER, url: TAYLOR_URL });
    installFakeUBlacklist(h, { blocked: ['youtube.com'] });
    await settleAll(h);
    const $ = (id) => h.document.getElementById(id);

    for (const id of ['container', 'card31']) {
        assert.equal($(id).querySelector(':scope > [data-ub-google-source-proxy]'), null, `${id} must not own a proxy`);
        assert.equal($(id).hasAttribute('data-ub-google-bridge-root'), false, `${id} must not be a bridge root`);
        assert.equal($(id).hasAttribute('data-ub-block'), false, `${id} must not be blocked`);
    }
    assert.equal($('video').getAttribute('data-ub-block'), '1', 'the YouTube video is blocked on its own root');
    assert.equal(proxyOf($('video')).href, 'https://www.youtube.com/watch?v=49wwwfz59rc');
    assert.equal(shownThroughAncestors(h, $('overview')), true, 'the Wikipedia Overview stays visible');
    assert.equal(shownThroughAncestors(h, $('social')), true, 'the Instagram post stays visible');
    assert.equal(shownThroughAncestors(h, $('video')), false);
    assert.deepEqual(overBroadBlocks(h), []);
    h.close();
});

test('a Videos carousel is never blocked on one of its videos: each video is judged alone', async () => {
    const h = createHarness({
        userAgent: MOBILE_UA,
        html: videoCarousel([
            { id: 'v1', url: 'https://www.youtube.com/watch?v=Wq3J6BY9H-E', title: 'I Tested EVERY iPad' },
            { id: 'v2', url: 'https://www.dailymotion.com/video/x8ipad', title: 'iPad review' },
            { id: 'v3', url: 'https://vimeo.com/123456', title: 'iPad Air' },
        ]),
        url: 'https://www.google.com/search?q=ipad+review',
    });
    installFakeUBlacklist(h, { blocked: ['youtube.com'] });
    await settleAll(h);
    const $ = (id) => h.document.getElementById(id);

    assert.equal($('carousel').hasAttribute('data-ub-block'), false, 'the carousel must not be blocked');
    assert.equal($('carousel').querySelector(':scope > [data-ub-google-source-proxy]'), null);
    assert.equal($('v1').getAttribute('data-ub-block'), '1');
    assert.equal(shownThroughAncestors(h, $('carousel-header')), true);
    assert.equal(shownThroughAncestors(h, $('v2')), true);
    assert.equal(shownThroughAncestors(h, $('v3')), true);
    assert.deepEqual(overBroadBlocks(h), []);
    h.close();
});

// Trimmed from Google's pages for q=how to tie a tie, signed out, 2026-12-27:
// the All tab's Images block, whose picture tiles are uBlacklist results of
// their own (uBlacklist's built-in Google rules, "Images", read each tile's
// first link).
for (const { layout, userAgent, block, tile } of [
    { layout: 'mobile', userAgent: MOBILE_UA, block: 'Ww4FFb vt6azd', tile: 'DyfMyc' },
    { layout: 'desktop', userAgent: '', block: 'SLPe5b M8OgIe', tile: 'vCUuC m3LIae' },
]) {
    test(`the ${layout} Images block is never blocked on one of its pictures: each picture is judged alone`, async () => {
        const picture = (id) => `<div id="${id}" class="${tile}"><div data-attrid="images universal"><img alt="" src="data:image/gif;base64,AA==">` +
            `<a href="/goto?url=${id}"></a><span class="Yt787">How to Tie a Tie</span></div></div>`;
        const h = createHarness({
            userAgent,
            html: `<div id="rso"><div class="MjjYud"><div id="images" class="${block}"><div id="images-header" role="heading" aria-level="2">Images</div>` +
                `${['p1', 'p2', 'p3'].map(picture).join('')}</div></div></div>`,
            wjd: {
                ...mapping('/goto?url=p1', 'https://www.youtube.com/watch?v=4bodEvwNMKI'),
                ...mapping('/goto?url=p2', 'https://www.wikihow.com/Tie-a-Tie'),
                ...mapping('/goto?url=p3', 'https://bespokeunit.com/suits/ties/how-to-tie/'),
            },
            url: 'https://www.google.com/search?q=how+to+tie+a+tie',
            sizes: { images: 300 },
        });
        installFakeUBlacklist(h, { blocked: ['youtube.com'], roots: `.Ww4FFb, .vt6azd, .${tile.split(' ')[0]}` });
        await settleAll(h);
        const $ = (id) => h.document.getElementById(id);

        assert.equal($('images').hasAttribute('data-ub-block'), false, 'the block must not be blocked');
        assert.equal(proxyOf($('images')), null, 'the block must not own a proxy');
        assert.equal($('p1').getAttribute('data-ub-block'), '1', 'the YouTube picture is blocked on its own');
        for (const id of ['images-header', 'p2', 'p3']) assert.equal(shownThroughAncestors(h, $(id)), true, `${id} stays visible`);
        assert.deepEqual(overBroadBlocks(h), []);
        h.close();
    });
}

// ---- 13.3.5: /goto data tied by the url= token; faviconV2 sites ----
// Trimmed from the 2026-10-30 16:05 iPhone capture (q=taylor swift,
// diag-instagram-1334 load3). Google appends the page's gsessionid to every
// /goto href in the DOM but not to the /goto strings in its inline data. A
// news card's inline entry has an empty [22][12] domain field and names its
// site only in a faviconV2 URL; the card's own favicon img is a data: URI
// placeholder until Google loads it lazily.
const GSESSIONID = 'kWWiinPldM_Hzt71giUlx2rvMJrTnCHXpn5K7dinnXrYFRCpNtbAOg';
const NEWS_DOMAINLESS_BLOB = 'CtkBL2dvdG8_dXJsPUNBRVNsZ0VCNnpzd0ZUdmRkVTZuWUZDSmY4dzlEYWoyWEViU1J5TWNpMml5ZFVkM1BEeTRVdnY5bl9rTGdyX0pNTF9YTXJUclRsS3B2bDVkYWNtSmgxc0t4aE96UE95a201TFRTYndhdFhRZk5XTmJKcktJTWVNRGh6amNQaUZHa2lNSFB4N2hOek1NdDFkS3VaOTJHRldBa1JJSFlheTIxSFBFRFBpbVkxT2NmNVFyYndOOXpmSDdpWjIzT3AtamJZSEliaWJRQzl6anNUOBIICgASABoCCAAaACICEAFIAFgAaAA';
const NEWS_URL = 'https://www.google.com/search?q=weather&tbm=nws';

function faviconURL(site) {
    return `https://encrypted-tbn3.gstatic.com/faviconV2?url=${site}&client=STREAM&size=16&type=FAVICON&fallback_opts=TYPE,SIZE,URL`;
}

// A news card's inline entry: [17] its /goto, [22][12] the domain-less blob,
// [31] title, snippet, publisher and favicon URL, [32] the /goto again.
function newsEntry(token, favicon, publisher = 'InStyle') {
    const goto = `/goto?url=${token}`;
    return [
        ...Array(17).fill(null), goto, null, null, null, null,
        [...Array(12).fill(null), NEWS_DOMAINLESS_BLOB], ...Array(8).fill(null),
        ['Story title', 'Story snippet', publisher, favicon],
        [null, 1, [null, null, 5, null, 'Story title', null, goto]],
    ];
}

function newsCard({ id, token, entryKey = null, gsessionid = GSESSIONID, publisher = 'InStyle', inner = '' }) {
    const href = `/goto?url=${token}${gsessionid ? `&amp;gsessionid=${gsessionid}` : ''}`;
    return `<div id="${id}" class="JJJtgd" data-news-cluster-id="${id}">` +
        (entryKey === null ? '' : `<div jsdata="l7Bhpb;_;${entryKey}"></div>`) +
        `<a class="aJWbwf kv0Dj" href="${href}">` +
        '<div class="T16mof"><img alt="" src="data:image/png;base64,iVBORw0KGgo="></div>' +
        `<div class="eAaXgc">Story title of ${id}</div><div class="OSrXXb"><span>2 hours ago</span></div>` +
        '<div class="xLCVmd"><img class="XNo5Ab" src="data:image/png;base64,iVBORw0KGgo=" alt="" data-deferred="3">' +
        `<span>${publisher}</span></div>${inner}</a></div>`;
}

function newsPage(cards, entries) {
    return `<div id="rso">${cards.join('')}</div>${inlineDataScript(entries)}`;
}

function released(card) {
    return card.getAttribute('data-ub-google-bridge-unresolved') === '1';
}

test('a news card whose /goto href carries gsessionid resolves from its own inline entry\'s faviconV2 site', async () => {
    for (const url of [TAYLOR_URL, NEWS_URL]) {
        const h = createHarness({
            userAgent: MOBILE_UA,
            url,
            html: newsPage(
                [newsCard({ id: 'instyle', token: 'tok-instyle', entryKey: 'e41' })],
                { e41: newsEntry('tok-instyle', faviconURL('https://www.instyle.com')) },
            ),
        });
        await settle(h);
        const card = h.document.getElementById('instyle');
        assert.ok(proxyOf(card), `${url}: the card's own data names its site`);
        assert.equal(proxyOf(card).getAttribute('href'), 'https://www.instyle.com/');
        assert.equal(released(card), false);
        assert.equal(h.window.getComputedStyle(card).display, 'none', 'bridged, so it waits for uBlacklist');
        assert.deepEqual(h.requests, []);
        h.close();
    }
});

test('every /goto lookup ignores href parameters other than url=, such as gsessionid', async () => {
    // Embedded destination data tied by token.
    const mapped = createHarness({
        userAgent: MOBILE_UA,
        wjd: mapping('/goto?url=gs-mapped', 'https://finance.yahoo.com/article'),
        html: '<div id="rso">' +
            organicCard({ id: 'mapped', goto: `/goto?url=gs-mapped&amp;gsessionid=${GSESSIONID}`, site: 'Yahoo Finance', meta: 'Markets' }) +
            '</div>',
    });
    await settle(mapped);
    assert.equal(proxyOf(mapped.document.getElementById('mapped'))?.href, 'https://finance.yahoo.com/article');
    assert.equal(mapped.api.resolveGoto(`/goto?url=gs-mapped&gsessionid=${GSESSIONID}`), 'https://finance.yahoo.com/article');
    mapped.close();

    // The inline [22][12] domain tied by token (no jsdata key on the card).
    const entry = capture.entries[capture.webEntryKey];
    const webRoot = capture.webRoot
        .replace(/ jsdata="l7Bhpb;_;[^"]+"/, '')
        .replace(/\/goto\?url=[A-Za-z0-9_-]+/g, `${entry[17]}&amp;gsessionid=${GSESSIONID}`);
    const inline = createHarness({ userAgent: MOBILE_UA, html: `<div id="rso">${webRoot}</div>${inlineDataScript(capture.entries)}` });
    await settle(inline);
    assert.equal(proxyOf(inline.document.querySelector('#rso > .Ww4FFb'))?.href, 'https://reddit.com/r/castiron/');
    inline.close();
});

test('a card takes a faviconV2 site only from data tied to its own /goto token', async () => {
    const h = createHarness({
        userAgent: MOBILE_UA,
        url: TAYLOR_URL,
        html: newsPage(
            [
                newsCard({ id: 'own', token: 'tok-own', entryKey: 'e-own' }),
                newsCard({ id: 'other', token: 'tok-other', entryKey: 'e-other' }),
                // Its jsdata names the entry of the first card; its own token has no data.
                newsCard({ id: 'mis-keyed', token: 'tok-mis-keyed', entryKey: 'e-own' }),
            ],
            {
                'e-own': newsEntry('tok-own', faviconURL('https://www.instyle.com')),
                'e-other': newsEntry('tok-other', faviconURL('https://pagesix.com'), 'Page Six'),
            },
        ),
    });
    await settleAll(h);
    assert.equal(proxyOf(h.document.getElementById('own'))?.getAttribute('href'), 'https://www.instyle.com/');
    assert.equal(proxyOf(h.document.getElementById('other'))?.getAttribute('href'), 'https://pagesix.com/');
    assert.equal(proxyOf(h.document.getElementById('mis-keyed')), null, 'another card\'s entry never resolves it');
    assert.equal(released(h.document.getElementById('mis-keyed')), true);
    h.close();
});

test('news cards of a blocked site, one per card, are all blocked and never shown or exposed', async () => {
    const ids = ['p1', 'p2', 'p3'];
    const h = createHarness({
        userAgent: MOBILE_UA,
        url: TAYLOR_URL,
        html: newsPage(
            [...ids.map((id) => newsCard({ id, token: `tok-${id}`, entryKey: `e-${id}`, publisher: 'People.com' })),
                newsCard({ id: 'allowed', token: 'tok-allowed', entryKey: 'e-allowed', publisher: 'VICE' })],
            {
                ...Object.fromEntries(ids.map((id) => [`e-${id}`, newsEntry(`tok-${id}`, faviconURL('https://people.com'), 'People.com')])),
                'e-allowed': newsEntry('tok-allowed', faviconURL('https://www.vice.com'), 'VICE'),
            },
        ),
    });
    const watchers = [...ids, 'allowed'].map((id) => watchVisible(h, h.document.getElementById(id)));
    installFakeUBlacklist(h, { blocked: ['people.com'], roots: '[data-news-cluster-id]' });
    await settleAll(h);
    watchers.forEach((w) => w.stop());
    ids.forEach((id, i) => {
        const card = h.document.getElementById(id);
        assert.equal(proxyOf(card)?.getAttribute('href'), 'https://people.com/');
        assert.equal(card.getAttribute('data-ub-block'), '1');
        assert.equal(watchers[i].everVisible(), false, `${id} is never visible`);
        assert.equal(card.hasAttribute('data-ub-google-bridge-exposed'), false);
    });
    assert.equal(h.document.getElementById('allowed').hasAttribute('data-ub-block'), false);
    assert.equal(shownThroughAncestors(h, h.document.getElementById('allowed')), true);
    assert.deepEqual(learned(h), {});
    assert.deepEqual(h.requests, []);
    h.close();
});
