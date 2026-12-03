const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

const repoRoot = path.resolve(__dirname, '..', '..');
const scriptPath = path.join(repoRoot, 'instacart_ad_remover.user.js');
const scriptSource = fs.readFileSync(scriptPath, 'utf8');

async function waitFor(predicate, description, timeoutMs = 1000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${description}`);
}

function createHarness() {
    const dom = new JSDOM(`<!doctype html>
<html>
<head></head>
<body>
  <main>
    <div role="region" aria-label='Results for "chips"' id="results-region">
      <div id="promo-row">
        <h2>Top Selling Snacks</h2>
        <div>
          <ul id="promo-list">
            <li id="promo-item"><div data-item-card="true">Promo organic item</div></li>
          </ul>
        </div>
      </div>

      <div id="results-heading"><h1>Results for "chips"</h1></div>

      <div id="result-row-1">
        <ul id="result-list-1">
          <li id="organic-1"><div data-item-card="true"><h3>Organic chips one</h3></div></li>
          <li id="sponsored"><div data-item-card="true"><h3>Sponsored chips</h3><ic-nt-tag>Sp onsored</ic-nt-tag></div></li>
        </ul>
      </div>

      <div id="result-row-2">
        <ul id="result-list-2">
          <li id="organic-2"><div data-item-card="true"><h3>Organic chips two</h3></div></li>
        </ul>
      </div>

      <div id="next-section">
        <h2>Dips and salsas</h2>
        <ul id="next-list">
          <li id="next-item"><div data-item-card="true"><h3>Organic salsa</h3></div></li>
        </ul>
      </div>
    </div>
  </main>
</body>
</html>`, {
        url: 'https://sameday.costco.ca/store/costco-canada/s?k=chips',
        runScripts: 'outside-only',
        pretendToBeVisual: true,
    });

    dom.window.eval(scriptSource);
    return dom;
}

test('search compaction stays inside the actual Results section', async () => {
    const dom = createHarness();
    const { document } = dom.window;

    try {
        await waitFor(
            () => document.getElementById('sponsored').classList.contains('instacart-cleanup-hidden'),
            'sponsored search result to be hidden',
        );

        const promoRow = document.getElementById('promo-row');
        const resultRow1 = document.getElementById('result-row-1');
        const organic1 = document.getElementById('organic-1');
        const organic2 = document.getElementById('organic-2');
        const nextSection = document.getElementById('next-section');
        const nextItem = document.getElementById('next-item');

        assert.equal(
            promoRow.contains(organic1) || promoRow.contains(organic2),
            false,
            'organic search results must not be moved into a promo carousel that precedes the Results heading',
        );
        assert.equal(resultRow1.contains(organic1), true);
        assert.equal(
            resultRow1.contains(organic2),
            true,
            'later search rows should still compact into the first actual search-results row',
        );
        assert.equal(
            nextSection.contains(nextItem),
            true,
            'the following category section must not be folded into search results',
        );
        assert.equal(
            document.getElementById('next-list').classList.contains('instacart-cleanup-hidden'),
            false,
            'the following category product list must remain visible',
        );
    } finally {
        dom.window.close();
    }
});

function setNaturalSize(image, width, height) {
    Object.defineProperty(image, 'naturalWidth', { value: width });
    Object.defineProperty(image, 'naturalHeight', { value: height });
}

// Live markup, 2026-12-02: the "Sponsored" label became an SVG image file
// with a random file name and random alt text, inside <pv-tag> in product
// cards and inside a plain block elsewhere.
test('sponsored labels drawn as SVG image files are recognised', async () => {
    const dom = new JSDOM(`<!doctype html>
<html>
<head></head>
<body>
  <main>
    <div id="brand-banner">
      <a href="/store/costco-canada/brands/soup">
        <h2>The season's soup</h2>
        <div><img id="banner-label" alt="Commercial offering" src="https://assets.example/assets/rspack/oTcVr24D-0a19b9be-v3.svg"></div>
      </a>
    </div>
    <div id="payment-row">
      <img id="payment-logo" alt="Card logo" src="https://assets.example/logos/card.svg">
      <button>Change</button>
    </div>
    <div id="unloaded-row">
      <img alt="Store logo" src="https://assets.example/logos/store.svg">
      <button>Shop</button>
    </div>
    <ul>
      <li id="image-labelled"><div data-item-card="true">
        <img alt="Chicken wings" src="https://images.example/wings.png">
        <h3>Chicken wings</h3>
        <pv-tag><img alt="Partner highlight" src="https://assets.example/assets/rspack/3rLyYde8-0a19b9be-v3.svg"></pv-tag>
      </div></li>
      <li id="ordinary"><div data-item-card="true">
        <img alt="Marketing board game" src="https://images.example/game.png">
        <h3>Marketing board game</h3>
      </div></li>
    </ul>
  </main>
</body>
</html>`, {
        url: 'https://sameday.costco.ca/store/costco-canada/s?k=chips',
        runScripts: 'outside-only',
        pretendToBeVisual: true,
    });
    const { document } = dom.window;
    const hidden = (id) => document.getElementById(id).classList.contains('instacart-cleanup-hidden');

    setNaturalSize(document.getElementById('banner-label'), 61, 12);
    setNaturalSize(document.getElementById('payment-logo'), 40, 24);
    dom.window.eval(scriptSource);

    try {
        await waitFor(() => hidden('image-labelled'), 'the image-labelled product to be hidden');
        await waitFor(() => hidden('brand-banner'), 'the image-labelled banner to be hidden');

        assert.equal(hidden('ordinary'), false, 'a product without a label image must stay visible');
        assert.equal(hidden('payment-row'), false, 'an SVG image that is not shaped like a text label is not a label');
        assert.equal(hidden('unloaded-row'), false, 'outside product cards an SVG image is judged only once it has loaded');
    } finally {
        dom.window.close();
    }
});
