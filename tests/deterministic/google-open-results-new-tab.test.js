'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const repoRoot = path.resolve(__dirname, '..', '..');
const scriptPath = path.join(repoRoot, 'google_open_results_new_tab.user.js');

const source = fs.readFileSync(scriptPath, 'utf8');

function makeDom(html) {
    const dom = new JSDOM(html, {
        url: 'https://www.google.com/search?q=example',
        runScripts: 'outside-only',
    });
    dom.window.eval(source);
    return dom;
}

test('ordinary left click suppresses later Google handlers without preventing native anchor action', () => {
    const dom = makeDom('<!doctype html><a id="result" href="https://example.com/"><h3>Example</h3></a>');
    const anchor = dom.window.document.getElementById('result');
    let laterHandlerCalls = 0;
    dom.window.addEventListener('click', () => {
        laterHandlerCalls += 1;
    });

    const event = new dom.window.MouseEvent('click', {
        bubbles: true,
        composed: true,
        cancelable: true,
        button: 0,
    });
    anchor.dispatchEvent(event);

    assert.equal(event.defaultPrevented, false);
    assert.equal(laterHandlerCalls, 0);
    assert.equal(anchor.target, '_blank');
    dom.window.close();
});

test('archive-prepared result is left to the archive userscript click path', () => {
    const dom = makeDom('<!doctype html><a id="result" data-archive-original-href="https://example.com/" href="https://archive.ph/x"><h3>Example</h3></a>');
    const anchor = dom.window.document.getElementById('result');
    let laterHandlerCalls = 0;
    dom.window.addEventListener('click', () => {
        laterHandlerCalls += 1;
    });

    anchor.dispatchEvent(new dom.window.MouseEvent('click', {
        bubbles: true,
        composed: true,
        cancelable: true,
        button: 0,
    }));

    assert.equal(laterHandlerCalls, 1);
    assert.equal(anchor.target, '_blank');
    dom.window.close();
});
