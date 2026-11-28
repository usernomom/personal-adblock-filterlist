const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../full-suite-support.mjs');
const header = '--- a/adguard-personal.txt\n+++ b/adguard-personal.txt\n@@ -1 +1 @@\n';

test('a Google userscript path touches Google', async () => {
  const { touchesGoogle } = await load();
  assert.equal(touchesGoogle(['Google-Cleanup.user.js'], ''), true);
});

test('a filter-list line adding a google.com rule touches Google', async () => {
  const { touchesGoogle } = await load();
  assert.equal(touchesGoogle([], `${header}+google.com##.ad\n`), true);
});

test('a filter-list line removing a Google rule touches Google', async () => {
  const { touchesGoogle } = await load();
  assert.equal(touchesGoogle([], `${header}-www.GOOGLE.com##.ad\n`), true);
});

test('filter-list rules for another site do not touch Google', async () => {
  const { touchesGoogle } = await load();
  assert.equal(touchesGoogle(['adguard-personal.txt'], `${header}+nofrills.ca##.ad\n+nofrills.ca##.promo\n`), false);
});

test('a non-Google userscript path does not touch Google', async () => {
  const { touchesGoogle } = await load();
  assert.equal(touchesGoogle(['instacart-ad-remover.user.js'], ''), false);
});

test('diff header lines naming google do not count', async () => {
  const { touchesGoogle } = await load();
  assert.equal(touchesGoogle([], '--- a/google.txt\n+++ b/google.txt\n context google\n'), false);
});
