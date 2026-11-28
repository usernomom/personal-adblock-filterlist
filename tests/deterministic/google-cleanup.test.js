const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    createHarness,
    hiddenReason,
} = require('../helpers/google-cleanup-harness');

const fixturesDir = path.resolve(__dirname, '..', 'fixtures');

function withRoot(inner, id = 'root') {
    return `<div id="rso"><div id="${id}">${inner}</div></div>`;
}

function queryLink(q, text = q) {
    return `<a href="/search?q=${encodeURIComponent(q)}">${text}</a>`;
}

function externalLink(url = 'https://example.com/article', text = 'Example') {
    return `<a href="${url}">${text}</a>`;
}

function youtubeLink(url = 'https://www.youtube.com/watch?v=test-video', text = 'YouTube video') {
    return `<a href="${url}">${text}</a>`;
}

function newsLink() {
    return '<a href="/search?q=topic&tbm=nws">News</a>';
}

function forumLink(value = '18') {
    return `<a href="/search?q=topic&udm=${value}">Forums</a>`;
}

function assertHidden(document, id, reason) {
    const node = document.getElementById(id);
    assert.ok(node, `fixture node #${id} must exist`);
    assert.equal(
        hiddenReason(node),
        reason,
        `#${id} should be hidden for reason "${reason}", got "${hiddenReason(node)}"`,
    );
    assert.equal(
        node.style.getPropertyValue('display'),
        'none',
        `#${id} should have inline display:none`,
    );
    return node;
}

function assertPreserved(document, id) {
    const node = document.getElementById(id);
    assert.ok(node, `fixture node #${id} must exist`);
    assert.equal(
        hiddenReason(node),
        null,
        `#${id} should remain preserved, got hide reason "${hiddenReason(node)}"`,
    );
    assert.notEqual(
        node.style.getPropertyValue('display'),
        'none',
        `#${id} should not have inline display:none`,
    );
    return node;
}

test('generic-section hides only the section when useful sibling content exists', () => {
    const h = createHarness({
        html: withRoot(
            '<g-section-with-header id="section">Refine results</g-section-with-header>' +
            `<div id="useful">${externalLink()}</div>`,
        ),
    });
    assertHidden(h.document, 'section', 'generic-section');
    assertPreserved(h.document, 'root');
    assertPreserved(h.document, 'useful');
    h.close();
});

test('generic-section preserves knowledge-semantic sections', () => {
    const h = createHarness({
        html: withRoot(
            '<g-section-with-header id="section"><div data-kpid="vise:/m/01smm">Columbus</div></g-section-with-header>',
        ),
    });
    assertPreserved(h.document, 'section');
    assertPreserved(h.document, 'root');
    h.close();
});

test('image vertical is preserved when it has protected entity/image attrid semantics', () => {
    const h = createHarness({
        html: withRoot(
            '<a href="/search?q=cats&udm=2">Images</a>' +
            '<div data-attrid="entity/images">Useful entity image</div>',
        ),
    });
    assertPreserved(h.document, 'root');
    h.close();
});

test('Short videos carousel linked by the named udm=short_vids vertical is removed (live 2026-10-03 shape)', () => {
    const h = createHarness({
        url: 'https://www.google.com/search?q=genini+argon&hl=en#ip=1',
        html: withRoot('<span>Short videos</span>' +
            '<a href="https://www.reddit.com/"></a><a href="/goto?url=CAES1">0:23</a><a href="/goto?url=CAES2"></a>' +
            '<a href="/search?q=gemini+argon&hl=en&udm=short_vids&sa=X">More short videos</a>'),
    });
    assertHidden(h.document, 'root', 'unwanted-vertical');
    h.close();
});

for (const [label, url] of [
    ['YouTube Music', 'https://music.youtube.com/playlist?list=spatial-audio'],
]) {
    test(`ordinary ${label} result is preserved for uBlacklist policy`, () => {
        const h = createHarness({
            html: withRoot(youtubeLink(url)),
        });
        assertPreserved(h.document, 'root');
        assert.equal(h.api.stats.reasons['youtube-result'], undefined);
        h.close();
    });
}

test('query refinement is removed when it has only Google query links', () => {
    const h = createHarness({
        html: withRoot(queryLink('alpha') + queryLink('beta')),
    });
    assertHidden(h.document, 'root', 'query-refinement');
    h.close();
});

test('ordinary external web result is preserved', () => {
    const h = createHarness({
        html: withRoot(`<h3>Useful result</h3>${externalLink()}`),
    });
    assertPreserved(h.document, 'root');
    h.close();
});

test('actual News route is preserved', () => {
    const h = createHarness({
        html: withRoot(`<div data-news-cluster-id="cluster">${newsLink()}</div>`),
    });
    assertPreserved(h.document, 'root');
    h.close();
});

test('forum route shields a root that also contains an unwanted vertical link', () => {
    const h = createHarness({
        html: withRoot(`${forumLink('18')}<a href="/search?q=topic&udm=7">Videos</a>`),
    });
    assertPreserved(h.document, 'root');
    h.close();
});

test('exact Columbus data-kpid regression fixture is preserved', () => {
    const html = fs.readFileSync(path.join(fixturesDir, 'columbus-data-kpid.html'), 'utf8');
    const h = createHarness({ html });
    assertPreserved(h.document, 'columbus-card');
    assert.equal(h.document.getElementById('columbus-card').dataset.kpid, 'vise:/m/01smm');
    h.close();
});

test('Toronto weather/entity regression fixture is preserved', () => {
    const html = fs.readFileSync(path.join(fixturesDir, 'toronto-weather-entity.html'), 'utf8');
    const h = createHarness({ html });
    assertPreserved(h.document, 'toronto-weather-card');
    h.close();
});

test('explicit udm page restores prior non-GC-8 hides and skips structural hiding', () => {
    const h = createHarness({
        url: 'https://www.google.com/search?q=test&udm=2',
        html:
            '<div id="rso"><div id="junk" data-google-cleanup-hidden="unwanted-vertical" style="display:none !important">' +
            `${externalLink()}<a href="/search?q=test&udm=7">Videos</a></div></div>` +
            '<form action="/search"><div><div id="suggest" jscontroller="abc"></div></div></form>',
    });
    assertPreserved(h.document, 'junk');
    assert.equal(h.document.getElementById('suggest').hasAttribute('jscontroller'), false);
    assert.equal(h.api.stats.scans, 0);
    h.close();
});

function relatedSearches(id, queries = ['funny cat videos for kids', 'very funny cat videos']) {
    return `<div id="${id}"><span role="heading" aria-level="2">People also search for</span>` +
        queries.map((q) => `<div>${queryLink(q)}</div>`).join('') + '</div>';
}

function videoResult(id) {
    return `<div id="${id}"><h3>Cat video</h3>` +
        '<a href="https://www.google.com/goto?url=opaque">Watch</a>' +
        '<a href="https://www.youtube.com/watch?v=cat">YouTube</a></div>';
}

const VIDEOS_URL = 'https://www.google.com/search?q=funny+cats&udm=7';

test('GC-8 hides related searches nested in the Videos tab result block and keeps the videos', () => {
    const h = createHarness({
        url: VIDEOS_URL,
        html: `<div id="rso" data-async-context="query:funny%20cats"><div id="block">${videoResult('v1')}` +
            `<div id="wrap">${relatedSearches('pasf')}</div>${videoResult('v2')}</div></div>`,
    });
    assertHidden(h.document, 'wrap', 'related-searches');
    assertPreserved(h.document, 'block');
    assertPreserved(h.document, 'v1');
    assertPreserved(h.document, 'v2');
    assert.equal(h.api.stats.scans, 0);
    h.close();
});

test('GC-8 hides related searches nested in a mixed All-results block', () => {
    const h = createHarness({
        html: withRoot(`${externalLink()}${relatedSearches('pasf', ['alpha one', 'beta two'])}`),
    });
    assertPreserved(h.document, 'root');
    assertHidden(h.document, 'pasf', 'related-searches');
    h.close();
});

const AUTOCORRECTED_URL = 'https://www.google.com/search?q=genini+argon&hl=en';
const CORRECTED_PAGER = '<a role="button" href="/search?q=gemini+argon&hl=en&start=10">More search results</a>';
const CORRECTED_PASF = ['Gemini 4 argon', 'Gemini 4 argon reddit'];

test('GC-8 keeps mobile "More search results" when Google autocorrected the query (live 2026-10-03 shape)', () => {
    const h = createHarness({
        url: AUTOCORRECTED_URL,
        html: '<div id="botstuff"><div id="outer"><div><div id="bres">' +
            `${relatedSearches('pasf', CORRECTED_PASF)}</div>` +
            `<h1>Page Navigation</h1><div id="pager">${CORRECTED_PAGER}</div></div></div></div>`,
    });
    h.run();
    assert.ok(hiddenReason(h.document.getElementById('pasf')), 'related searches should still be hidden');
    assertPreserved(h.document, 'outer');
    assertPreserved(h.document, 'pager');
    assert.equal(h.document.querySelector('#pager a').closest('[data-google-cleanup-hidden]'), null);
    h.close();
});

const CORRECTED_AOMD_PAGER = '<a role="button" aria-label="More search results" ' +
    'href="https://www.google.com/search?q=gemini+argon&aomd=1&sxsrf=x">More search results</a>';

test('GC-8 keeps the aomd=1 "More search results" button when Google autocorrected the query (live 2026-10-03 shape)', () => {
    const h = createHarness({
        url: AUTOCORRECTED_URL,
        html: '<div id="botstuff"><div id="outer"><div><div id="bres">' +
            `${relatedSearches('pasf', CORRECTED_PASF)}</div>` +
            `<h1>Page Navigation</h1><div id="pager">${CORRECTED_AOMD_PAGER}</div></div></div></div>`,
    });
    h.run();
    assert.ok(hiddenReason(h.document.getElementById('pasf')), 'related searches should still be hidden');
    assertPreserved(h.document, 'outer');
    assertPreserved(h.document, 'pager');
    h.close();
});

test('GC-6 an earlier hide is undone when pagination is later inserted into it', () => {
    const h = createHarness({
        url: AUTOCORRECTED_URL,
        html: `<div id="rso"><div id="block">${externalLink()}<div id="wrap">` +
            `${relatedSearches('pasf', CORRECTED_PASF)}</div></div></div>`,
    });
    h.run();
    assertHidden(h.document, 'wrap', 'related-searches');
    h.document.getElementById('wrap').insertAdjacentHTML('beforeend', `<div id="pager">${CORRECTED_PAGER}</div>`);
    h.run();
    assertPreserved(h.document, 'wrap');
    assertPreserved(h.document, 'pager');
    assertHidden(h.document, 'pasf', 'related-searches');
    h.close();
});

test('GC-8 hides Forums-tab related searches whose links stay on the Forums tab', () => {
    const h = createHarness({
        url: 'https://www.google.com/search?q=funny+cats&udm=18',
        html: `<div id="rso"><div id="mix">${externalLink('https://www.reddit.com/r/cats/')}<div id="pasf">` +
            '<a href="/search?q=cat+memes&udm=18">cat memes</a><a href="/search?q=cat+jokes&udm=18">cat jokes</a>' +
            '</div></div></div>',
    });
    assertHidden(h.document, 'pasf', 'related-searches');
    assertPreserved(h.document, 'mix');
    h.close();
});

test('GC-8 keeps related-search carousels inside knowledge panels', () => {
    const h = createHarness({
        url: VIDEOS_URL,
        html: `<div id="rso"><div id="block">${videoResult('v')}` +
            `<div data-attrid="kc:/film/film:cast"><div id="cast">${queryLink('actor one')}${queryLink('actor two')}</div></div>` +
            '</div></div>',
    });
    assertPreserved(h.document, 'cast');
    h.close();
});

test('previously hidden roots remain hidden on later runs without double-counting', () => {
    const h = createHarness({
        html: withRoot(queryLink('a') + queryLink('b')),
    });
    const root = assertHidden(h.document, 'root', 'query-refinement');
    const before = h.api.stats;
    root.style.removeProperty('display');
    h.run();
    assertHidden(h.document, 'root', 'query-refinement');
    const after = h.api.stats;
    assert.equal(after.hidden, before.hidden);
    assert.deepEqual(after.reasons, before.reasons);
    assert.equal(after.scans, before.scans + 1);
    h.close();
});

test('async search contexts expose visible slots as result roots', () => {
    const h = createHarness({
        html:
            '<div data-async-type="arc" data-async-rclass="search">' +
            '<div data-async-context="query:test">' +
            '<div id="async-container">' +
            `<div id="async-junk">${queryLink('a')}${queryLink('b')}</div>` +
            `<div id="async-web">${externalLink()}</div>` +
            '</div></div></div>',
    });
    assertHidden(h.document, 'async-junk', 'query-refinement');
    assertPreserved(h.document, 'async-web');
    h.close();
});



test('unsolicited video play events are immediately paused', () => {
    const h = createHarness({
        html: '<video id="preview" muted playsinline></video>',
    });
    const video = h.document.getElementById('preview');
    let pauses = 0;
    video.pause = () => { pauses += 1; };
    video.dispatchEvent(new h.window.Event('play'));
    assert.ok(pauses >= 1);
    h.close();
});

test('video autoplay added later is stripped by the mutation guard', async () => {
    const h = createHarness();
    const video = h.document.createElement('video');
    video.autoplay = true;
    h.document.body.appendChild(video);
    await Promise.resolve();
    assert.equal(video.hasAttribute('autoplay'), false);
    assert.equal(video.autoplay, false);
    h.close();
});
