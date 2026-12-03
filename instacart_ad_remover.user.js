// ==UserScript==
// @name         Instacart Ad Remover
// @description  Removes sponsored products and placements, compacts search results, and hides cart cross-sells.
// @version      92
// @license      MIT
// @match        https://*.instacart.ca/*
// @match        https://*.instacart.com/*
// @match        https://sameday.costco.ca/*
// @downloadURL  https://raw.githubusercontent.com/usernomom/personal-adblock-filterlist/main/instacart_ad_remover.user.js
// @updateURL    https://raw.githubusercontent.com/usernomom/personal-adblock-filterlist/main/instacart_ad_remover.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

/*
 * BEHAVIOUR SPEC - exactly what this script does, by rule ID. Update it in
 * the same change as any code change; rules change only on the owner's
 * request.
 *
 * IC-1 Sponsored product cards. When a product card contains a sponsored
 *      signal (the ad-eligibility attribute; a tag or text reading
 *      "Sponsored", including Instacart's misspellings; an image labelled
 *      sponsored; or a label image, IC-8), its list item (or the card) is
 *      hidden. Cards without a signal must stay visible.
 * IC-2 Sponsored placements outside cards. When a sponsored label (text, or
 *      a loaded label image, IC-8) sits outside any product card, the
 *      smallest containing placement is hidden: its block in the "Results
 *      for..." section, its block in a unified placement area, its article
 *      or placement container, or the smallest block containing it.
 *      Old-layout storefront placements with a sponsored signal and no
 *      product cards are also hidden.
 * IC-3 Search compaction. In the "Results for..." section, ordinary results
 *      from later lists (up to the next section heading) are moved into the
 *      first results list and the emptied lists are hidden. Content before
 *      "Results for..." and sections after the next heading stay untouched.
 * IC-4 Cart cross-sells. On cart or checkout pages, or when the cart drawer
 *      is open, sections headed exactly "Suggested items", "You may also
 *      like", "Recommended for you" or "Before you go" are hidden. Cart lines
 *      must stay visible.
 * IC-5 Tip to $0. When the delivery tip is not $0.00: open Other/Edit; in
 *      "Say thanks with a tip" select the other-amount option, enter 0 and
 *      press Save tip; on the $0 confirmation press Continue with tip.
 *      End state: tip reads $0.00 with no dialog open.
 * IC-6 Checkout aisle. On a checkout-aisle page, press the visible
 *      "Continue to checkout" once.
 * IC-7 Timing. IC-1 to IC-6 re-run after page changes, when an image
 *      finishes loading, on Back/Forward, and every 1.5 s.
 * IC-8 Label images. Instacart draws "Sponsored" as an SVG image file with a
 *      random file name and random alt text; its other icons are inline SVG
 *      and its photos are raster files. An SVG image file (or SVG data URI)
 *      is a label image when, once loaded, it is at least three times wider
 *      than tall, like a line of text. Inside a product card it also counts
 *      before it has loaded; outside cards only after.
 * Test marker: html[data-instacart-ad-remover-version] = @version.
 */

(function () {
  'use strict';

  const HIDDEN_CLASS = 'instacart-cleanup-hidden';
  const VERSION = '92';
  const SPONSORED_TEXTS = new Set([
    'advertisingcontenthere',
    'advertisement',
    'paidad',
    'anad',
    'advertise',
    'promoted',
    'sponsored',
    'sponsoreed',
    'spaahnserd',
    'spawhnserd',
    'spawnserd',
    'spaunsered',
    'spaunserd',
    'spauncered',
    'spauncerd',
    'spohnserd',
    'spohncerd',
    'spohncered',
    'spawncerd',
    'spawncered'
  ]);

  const cleanupCss = `
    .${HIDDEN_CLASS} {
      display: none !important;
    }
  `;

  function installStyles() {
    const target = document.head || document.documentElement;
    if (!target) {
      document.addEventListener('DOMContentLoaded', installStyles, { once: true });
      return;
    }

    const style = document.createElement('style');
    style.textContent = cleanupCss;
    target.append(style);
  }

  installStyles();

  // Live-install marker for the iPhone harness. Re-applied on each cleanup
  // pass because client rendering may replace root attributes.
  function publishVersion() {
    document.documentElement?.setAttribute('data-instacart-ad-remover-version', VERSION);
  }

  publishVersion();

  function normalizeText(value) {
    return (value || '').toLowerCase().replace(/[^a-z]/g, '');
  }

  function isSponsoredText(value) {
    const normalized = normalizeText(value);
    return SPONSORED_TEXTS.has(normalized) || normalized.includes('sponsored');
  }

  function isSvgImage(image) {
    const source = image.currentSrc || image.src || '';
    if (/^data:image\/svg\+xml/i.test(source)) return true;

    try {
      return /\.svg$/i.test(new URL(source, location.href).pathname);
    } catch {
      return false;
    }
  }

  function isLoadedLabelImage(image) {
    return isSvgImage(image) &&
      image.naturalHeight > 0 &&
      image.naturalWidth >= 3 * image.naturalHeight;
  }

  function imageHasSponsoredSignal(image) {
    if (isSvgImage(image) && (!image.naturalHeight || isLoadedLabelImage(image))) {
      return true;
    }

    return ['alt', 'aria-label', 'title']
      .map((name) => image.getAttribute(name))
      .some(isSponsoredText);
  }

  function elementHasSponsoredSignal(element) {
    if (!element) return false;

    if (
      element.matches?.('[data-cfp-eligible]') ||
      element.querySelector?.('[data-cfp-eligible]')
    ) {
      return true;
    }

    const tags = [
      ...(element.matches?.('ic-nt-tag') ? [element] : []),
      ...(element.querySelectorAll?.('ic-nt-tag') || [])
    ];

    if (tags.some((tag) => isSponsoredText(tag.innerText || tag.textContent))) return true;
    if (isSponsoredText(element.innerText || element.textContent)) return true;

    return [...(element.querySelectorAll?.('img') || [])]
      .some(imageHasSponsoredSignal);
  }

  function isSponsoredLabel(element) {
    if (!element) return false;

    if (element.matches?.('img') && isLoadedLabelImage(element)) return true;

    if (element.matches?.('[data-cfp-eligible]')) {
      return elementHasSponsoredSignal(element);
    }

    const accessibleLabels = ['alt', 'aria-label', 'title']
      .map((name) => element.getAttribute?.(name))
      .filter(Boolean);

    if (accessibleLabels.some(isSponsoredText)) return true;

    const text = normalizeText(element.innerText || element.textContent);
    if (!text || text.length > 40 || !isSponsoredText(text)) return false;

    return ![...element.children].some((child) => {
      const childText = normalizeText(child.innerText || child.textContent);
      return childText && childText.length <= 40 && isSponsoredText(childText);
    });
  }

  function sponsoredMarkers(root = document) {
    return [...root.querySelectorAll(
      'ic-nt-tag, [data-cfp-eligible], [aria-label*="sponsor" i], ' +
      '[title*="sponsor" i], img, span, p, small, div'
    )].filter(isSponsoredLabel);
  }

  function directChildWithin(element, containerOrSelector) {
    const container = typeof containerOrSelector === 'string'
      ? element.closest(containerOrSelector)
      : containerOrSelector;

    if (!container) return null;

    let child = element;
    while (child.parentElement && child.parentElement !== container) {
      child = child.parentElement;
    }

    return child.parentElement === container ? child : null;
  }

  function searchResultRegionFor(element) {
    let candidate = element;

    while (candidate) {
      if (
        candidate.matches?.('[role="region"][aria-label]') &&
        normalizeText(candidate.getAttribute('aria-label')).startsWith('resultsfor')
      ) {
        return candidate;
      }

      candidate = candidate.parentElement;
    }

    return null;
  }

  function inferredPlacementFor(marker) {
    let candidate = marker.parentElement;
    let smallestContentContainer = null;

    while (
      candidate &&
      !candidate.matches('main, [role="main"], body, html')
    ) {
      const hasPlacementContent = [...candidate.querySelectorAll(
        'img, picture, video, a[href], button'
      )].some((content) => content !== marker);
      const isSemanticBoundary = candidate.matches(
        'section, article, [role="region"]'
      );

      if (!smallestContentContainer && (hasPlacementContent || isSemanticBoundary)) {
        smallestContentContainer = candidate;
      }

      const cardCount = candidate.querySelectorAll('[data-item-card="true"]').length;
      const parentCardCount = candidate.parentElement?.querySelectorAll(
        '[data-item-card="true"]'
      ).length || 0;

      if (cardCount > 0 && parentCardCount > cardCount) return candidate;

      candidate = candidate.parentElement;
    }

    return smallestContentContainer;
  }

  function hide(element) {
    if (element && !element.classList.contains(HIDDEN_CLASS)) {
      element.classList.add(HIDDEN_CLASS);
    }
  }

  function productCards(root = document) {
    return [...root.querySelectorAll(
      '[data-item-card="true"], div[aria-label="Product"][role="group"]'
    )];
  }

  function productListItem(card) {
    const cardRoot = card.closest('[data-item-card="true"]') || card;
    const listItem = cardRoot.closest('li');

    return listItem || cardRoot;
  }

  function hideSponsoredProducts(root = document) {
    const seen = new Set();

    for (const card of productCards(root)) {
      const cardRoot = card.closest('[data-item-card="true"]') || card;
      if (seen.has(cardRoot)) continue;
      seen.add(cardRoot);

      if (elementHasSponsoredSignal(cardRoot)) {
        hide(productListItem(cardRoot));
      }
    }
  }

  function hideStandalonePlacements(root = document) {
    const markers = sponsoredMarkers(root);

    for (const marker of markers) {
      if (marker.closest('[data-item-card="true"], [aria-label="Product"]')) continue;

      const resultRegion = searchResultRegionFor(marker);
      const searchPlacement = directChildWithin(marker, resultRegion);

      if (searchPlacement) {
        hide(searchPlacement);
        continue;
      }

      const unifiedPlacement = directChildWithin(marker, '[data-placements="unified"]');

      if (unifiedPlacement) {
        hide(unifiedPlacement);
        continue;
      }

      const explicitTarget = marker.closest(
        'article, [data-testid*="placement" i], [data-testid*="sponsor" i]'
      );

      if (explicitTarget) {
        hide(explicitTarget);
        continue;
      }

      const inferredTarget = inferredPlacementFor(marker);
      if (inferredTarget) hide(inferredTarget);
    }

    const legacyPlacements = root.querySelectorAll(
      '#storefront-placements-content article, #store-wrapper article'
    );

    for (const placement of legacyPlacements) {
      if (
        !placement.querySelector('[data-item-card="true"]') &&
        elementHasSponsoredSignal(placement)
      ) {
        hide(placement);
      }
    }
  }

  function isProductList(list) {
    return [...list.children].some((item) =>
      item.tagName === 'LI' && item.querySelector(':scope > [data-item-card="true"]')
    );
  }

  function searchResultProductLists(region) {
    const children = [...region.children];
    const resultsHeadingIndex = children.findIndex((child) => {
      const heading = child.querySelector('h1, h2');
      return heading &&
        normalizeText(heading.textContent).startsWith('resultsfor');
    });

    if (resultsHeadingIndex < 0) {
      return [...region.querySelectorAll('ul')].filter(isProductList);
    }

    const lists = [];

    for (const child of children.slice(resultsHeadingIndex + 1)) {
      const sectionHeading = [...child.querySelectorAll('h1, h2')]
        .find((heading) => !heading.closest('[data-item-card="true"], [aria-label="Product"]'));

      if (sectionHeading) break;

      const childLists = [
        ...(child.matches?.('ul') ? [child] : []),
        ...child.querySelectorAll('ul')
      ].filter(isProductList);

      lists.push(...childLists);
    }

    return lists;
  }

  function compactSearchResults(root = document) {
    const resultRegions = [...root.querySelectorAll('[role="region"][aria-label]')]
      .filter((region) => normalizeText(region.getAttribute('aria-label')).startsWith('resultsfor'));

    for (const region of resultRegions) {
      const lists = searchResultProductLists(region);
      if (!lists.length) continue;

      const primaryList = lists[0];

      for (const list of lists) {
        const items = [...list.children].filter((item) =>
          item.tagName === 'LI' && item.querySelector(':scope > [data-item-card="true"]')
        );

        for (const item of items) {
          if (elementHasSponsoredSignal(item)) {
            hide(item);
          } else if (list !== primaryList) {
            primaryList.append(item);
          }
        }

        if (list !== primaryList) {
          const row = list.parentElement;
          hide(row && row !== region && row.children.length === 1 ? row : list);
        }
      }
    }
  }

  function inCartOrCheckout() {
    return /\/(?:cart|checkout)(?:\/|$)/i.test(location.pathname) ||
      Boolean(document.querySelector('#cart-body'));
  }

  function hideCartCrossSells(root = document) {
    if (!inCartOrCheckout()) return;

    const unwantedHeadings = new Set([
      'suggesteditems',
      'youmayalsolike',
      'recommendedforyou',
      'beforeyougo'
    ]);

    const headings = root.querySelectorAll('h1, h2, h3, h4, [role="heading"]');

    for (const heading of headings) {
      if (!unwantedHeadings.has(normalizeText(heading.textContent))) continue;

      const cartBody = heading.closest('#cart-body');
      let target = heading.closest('section, article, [role="region"]');

      if (!target && cartBody) {
        target = heading;
        while (target.parentElement && target.parentElement !== cartBody) {
          target = target.parentElement;
        }
      }

      hide(target);
    }

    for (const section of root.querySelectorAll('#cart-body > div')) {
      if (normalizeText(section.textContent).includes('suggesteditems')) hide(section);
    }
  }

  function isVisible(element) {
    return Boolean(element && (
      element.offsetWidth ||
      element.offsetHeight ||
      element.getClientRects().length
    ));
  }

  function setNativeInputValue(input, value) {
    const view = input.ownerDocument?.defaultView || window;
    const setter = Object.getOwnPropertyDescriptor(
      view.HTMLInputElement.prototype,
      'value'
    )?.set;

    if (setter) {
      setter.call(input, value);
    } else {
      input.value = value;
    }

    const InputEventCtor = view.InputEvent || InputEvent;
    const EventCtor = view.Event || Event;

    input.dispatchEvent(new InputEventCtor('input', {
      bubbles: true,
      inputType: 'insertText',
      data: value
    }));
    input.dispatchEvent(new EventCtor('change', { bubbles: true }));
  }

  function setInputValueViaEditing(input, value) {
    input.focus();

    try {
      input.setSelectionRange(0, input.value.length);
    } catch {
      input.select?.();
    }

    try {
      document.execCommand('insertText', false, value);
    } catch {
      // Fall through to the React/native setter path below.
    }

    if (Number.parseFloat(input.value) !== Number.parseFloat(value)) {
      setNativeInputValue(input, value);
    }
  }

  // Keep the checkout tip at zero. Instacart renders the preset buttons in the
  // summary, the custom amount controls in a modal, and a second confirmation
  // modal for a $0 tip, so each state is handled independently and idempotently.
  function handleTipOptions(root = document) {
    const visibleDialogs = [...root.querySelectorAll('[role="dialog"]')]
      .filter(isVisible);

    const zeroTipConfirmation = visibleDialogs.find((dialog) =>
      [...dialog.querySelectorAll('button')].some(
        (button) => normalizeText(button.textContent) === 'continuewithtip'
      )
    );

    if (zeroTipConfirmation) {
      const continueButton = [...zeroTipConfirmation.querySelectorAll('button')]
        .find((button) => normalizeText(button.textContent) === 'continuewithtip');

      if (continueButton && !continueButton.disabled) continueButton.click();
      return;
    }

    const tipDialog = visibleDialogs.find(
      (dialog) =>
        normalizeText(dialog.getAttribute('aria-label')) === 'saythankswithatip'
    );

    if (tipDialog) {
      const otherRadio = tipDialog.querySelector('#radio-base-option-4');

      if (otherRadio && !otherRadio.checked) {
        otherRadio.click();
        return;
      }

      const otherInput = tipDialog.querySelector(
        'input[placeholder="Other amount"], input[type="text"]'
      );

      if (!otherInput) return;

      if (Number.parseFloat(otherInput.value) !== 0) {
        setInputValueViaEditing(otherInput, '0');
        otherInput.blur();
        setTimeout(scheduleCleanup, 150);
        return;
      }

      const saveButton = [...tipDialog.querySelectorAll('button')]
        .find((button) => normalizeText(button.textContent) === 'savetip');

      if (saveButton && !saveButton.disabled) saveButton.click();
      return;
    }

    for (const tipDiv of root.querySelectorAll('div[aria-label="Tip Options"]')) {
      const tipContainer = tipDiv.parentElement;
      const tipHeading = tipContainer
        ? [...tipContainer.querySelectorAll('h3')]
          .find((heading) => normalizeText(heading.textContent) === 'deliverytip')
        : null;
      const tipAmount = tipHeading?.parentElement
        ?.querySelector(':scope > span')
        ?.textContent.trim();

      if (tipAmount === '$0.00') continue;

      const openButton = [...tipDiv.querySelectorAll('button')]
        .find((button) => ['other', 'edit'].includes(normalizeText(button.textContent)));

      if (openButton && !openButton.disabled) {
        openButton.click();
        return;
      }
    }
  }

  function inCheckoutAisle() {
    return /\/checkout_aisle(?:\/|$)/i.test(location.pathname);
  }

  function continuePastCheckoutCrossSell(root = document) {
    if (!inCheckoutAisle()) return;

    const continueButton = [...root.querySelectorAll('button')]
      .find((button) =>
        normalizeText(button.textContent) === 'continuetocheckout' &&
        isVisible(button)
      );

    if (
      !continueButton ||
      continueButton.disabled ||
      continueButton.dataset.cleanupClicked
    ) {
      return;
    }

    continueButton.dataset.cleanupClicked = 'true';
    setTimeout(() => {
      if (
        continueButton.isConnected &&
        !continueButton.disabled &&
        isVisible(continueButton)
      ) {
        continueButton.click();
      }
    }, 250);
  }

  let cleanupScheduled = false;

  function runCleanup() {
    cleanupScheduled = false;
    publishVersion();
    hideSponsoredProducts();
    hideStandalonePlacements();
    compactSearchResults();
    hideCartCrossSells();
    handleTipOptions();
    continuePastCheckoutCrossSell();
  }

  function scheduleCleanup() {
    if (cleanupScheduled) return;
    cleanupScheduled = true;
    setTimeout(runCleanup, 50);
  }

  function start() {
    const observer = new MutationObserver(scheduleCleanup);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    scheduleCleanup();

    document.addEventListener('load', scheduleCleanup, true);
    window.addEventListener('pageshow', scheduleCleanup);
    window.addEventListener('popstate', scheduleCleanup);
    window.setInterval(scheduleCleanup, 1500);
  }

  if (document.documentElement) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
