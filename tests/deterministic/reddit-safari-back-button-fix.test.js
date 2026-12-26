'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const repoRoot = path.resolve(__dirname, '..', '..');
const scriptPath = path.join(repoRoot, 'reddit_safari_back_button_fix.user.js');
const source = fs.readFileSync(scriptPath, 'utf8');

function makeDom(url, options = {}) {
    const {
        navigationType = 'navigate',
        historyLength = 2,
        now = 10_000,
        beforeScript = () => {},
    } = options;

    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
        url,
        runScripts: 'outside-only',
    });

    const calls = {
        close: 0,
        forward: 0,
        timers: [],
    };

    dom.window.performance.getEntriesByType = type =>
        type === 'navigation' ? [{ type: navigationType }] : [];

    Object.defineProperty(dom.window.history, 'length', { value: historyLength });

    dom.window.close = () => {
        calls.close += 1;
    };
    dom.window.history.forward = () => {
        calls.forward += 1;
    };
    dom.window.Date.now = () => now;
    dom.window.setTimeout = (fn, delay) => {
        calls.timers.push({ fn, delay });
        return calls.timers.length;
    };

    beforeScript(dom.window);
    dom.window.eval(source);
    return { dom, calls };
}

test('ordinary Reddit navigation is untouched', () => {
    const h = makeDom('https://www.reddit.com/r/test/', {
        navigationType: 'navigate',
        historyLength: 2,
    });
    assert.equal(h.calls.close, 0);
    assert.equal(h.calls.forward, 0);
    assert.deepEqual(h.calls.timers, []);
    assert.equal(h.dom.window.document.documentElement.getAttribute('data-reddit-safari-backfix-version'), '1.4.13-macaque-clean');
    h.dom.window.close();
});

const POST = 'https://www.reddit.com/r/test/comments/1/post/';
const CHALLENGE_COPY = `${POST}?solution=x&js_challenge=1&jsc_token=y&jsc_orig_r=`;

// The tab's sessionStorage after leaving each of these pages in turn.
function storageAfterLeaving(...urls) {
    let stored = {};
    for (const url of urls) {
        const h = makeDom(url, { beforeScript: window => Object.assign(window.sessionStorage, stored) });
        h.dom.window.dispatchEvent(new h.dom.window.PageTransitionEvent('pagehide', { persisted: false }));
        stored = { ...h.dom.window.sessionStorage };
        h.dom.window.close();
    }
    return stored;
}

function backTo(url, stored, options = {}) {
    return makeDom(url, {
        navigationType: 'back_forward',
        ...options,
        beforeScript: window => Object.assign(window.sessionStorage, stored),
    });
}

function assertEscapes(h) {
    assert.equal(h.dom.window.document.documentElement.getAttribute('data-reddit-safari-backfix-action'), 'blank-replace');
    assert.deepEqual(h.calls.timers.map(timer => timer.delay), [500]);
    assert.equal(h.calls.close, 0);
    assert.equal(h.calls.forward, 0);
    h.dom.window.close();
}

function assertUntouched(h) {
    assert.equal(h.dom.window.document.documentElement.getAttribute('data-reddit-safari-backfix-action'), null);
    assert.deepEqual(h.calls.timers, []);
    h.dom.window.close();
}

test('Back from the challenge copy of the same page escapes the trap', () => {
    assertEscapes(backTo(POST, storageAfterLeaving(POST, CHALLENGE_COPY)));
});

test('Back from the challenge copy into the back-forward cache escapes the trap', () => {
    const h = makeDom(POST);
    Object.assign(h.dom.window.sessionStorage, storageAfterLeaving(CHALLENGE_COPY));
    h.dom.window.dispatchEvent(new h.dom.window.PageTransitionEvent('pageshow', { persisted: true }));
    assertEscapes(h);
});

test('Back from the challenge copy is left alone when the tab has a longer history', () => {
    assertUntouched(backTo(POST, storageAfterLeaving(POST, CHALLENGE_COPY), { historyLength: 3 }));
});

test('Back from a user profile returns to the post', () => {
    assertUntouched(backTo(POST, storageAfterLeaving(POST, 'https://www.reddit.com/user/someone/')));
});

test('Back from a user profile into the back-forward cache returns to the post', () => {
    const h = makeDom(POST);
    Object.assign(h.dom.window.sessionStorage, storageAfterLeaving('https://www.reddit.com/user/someone/'));
    h.dom.window.dispatchEvent(new h.dom.window.PageTransitionEvent('pageshow', { persisted: true }));
    assertUntouched(h);
});

test('Back from another site returns to the post', () => {
    assertUntouched(backTo(POST, storageAfterLeaving(POST)));
});

test('Back from another site returns to a challenge copy that is the first page of its tab', () => {
    assertUntouched(backTo(CHALLENGE_COPY, storageAfterLeaving(CHALLENGE_COPY)));
});

test('a link from the challenge copy to the same page is not a Back', () => {
    assertUntouched(backTo(`${POST}?sort=new`, storageAfterLeaving(CHALLENGE_COPY), { navigationType: 'navigate' }));
});
