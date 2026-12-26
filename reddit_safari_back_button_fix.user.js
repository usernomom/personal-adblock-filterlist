// ==UserScript==
// @name         Reddit Safari Back Button Fix
// @namespace    local.reddit.safari.backfix
// @version      1.4.13-macaque-clean
// @description  Escape Reddit's short Safari Back-history trap without closing other tabs or interfering with ordinary navigation.
// @match        https://reddit.com/*
// @match        https://*.reddit.com/*
// @run-at       document-start
// @grant        GM.log
// @grant        GM_log
// @downloadURL  https://raw.githubusercontent.com/usernomom/personal-adblock-filterlist/main/reddit_safari_back_button_fix.user.js
// @updateURL    https://raw.githubusercontent.com/usernomom/personal-adblock-filterlist/main/reddit_safari_back_button_fix.user.js
// ==/UserScript==

/*
 * BEHAVIOUR SPEC - exactly what this script does, by rule ID. Update it in
 * the same change as any code change; rules change only on the owner's
 * request.
 *
 * RB-1 Back trap escape. Reddit answers some first visits with a challenge
 *      page that sends itself to the same address plus js_challenge=1, so
 *      Back from the real page leads to the same page again. When Back (or
 *      a restore from the back-forward cache) leads a top-level Reddit page
 *      there from its own js_challenge copy and the tab's history has at
 *      most 2 entries, it sets
 *      data-reddit-safari-backfix-action=blank-replace and after 0.5 s
 *      replaces the page with about:blank (no new history entry). At most
 *      4 times per tab, and not within 1.2 s of the previous escape.
 * RB-3 Must not act on ordinary navigation (first visits, link clicks,
 *      reloads, Back from any other page) or on tabs with longer history,
 *      and never closes tabs.
 * Test marker: html[data-reddit-safari-backfix-version] = @version.
 */

(() => {
    'use strict';

    const VERSION = '1.4.13-macaque-clean';
    function publishVersion() {
        document.documentElement?.setAttribute('data-reddit-safari-backfix-version', VERSION);
    }
    publishVersion();
    addEventListener('DOMContentLoaded', publishVersion, { once: true });
    addEventListener('pageshow', publishVersion, true);

    const CONFIG = Object.freeze({
        debug: false,
        maxHistoryLengthForTrap: 2,
        escapeDelayMs: 500,
        minMsBetweenActions: 1200,
        maxActionsPerTab: 4,
    });

    const RETURN_MARKER_KEY = 'reddit-safari-backfix-return';
    // Read before Reddit's own code can rewrite the address.
    const isChallengeCopy = new URLSearchParams(location.search).has('js_challenge');
    let lastActionAt = 0;
    let actionCount = 0;

    function log(...parts) {
        if (!CONFIG.debug) return;
        try {
            if (typeof GM !== 'undefined' && GM && typeof GM.log === 'function') {
                GM.log('[reddit-safari-backfix]', ...parts);
                return;
            }
        } catch (_) {}
        try {
            if (typeof GM_log === 'function') {
                GM_log(['[reddit-safari-backfix]', ...parts].join(' '));
            }
        } catch (_) {}
    }

    function isTopWindow() {
        try {
            return window.top === window.self;
        } catch (_) {
            return false;
        }
    }

    function isRedditHost(hostname) {
        const host = String(hostname || '').toLowerCase();
        return host === 'reddit.com' || host.endsWith('.reddit.com');
    }

    function navType() {
        try {
            const entry = performance.getEntriesByType('navigation')[0];
            if (entry && entry.type) return entry.type;
        } catch (_) {}
        try {
            if (performance.navigation && performance.navigation.type === 2) {
                return 'back_forward';
            }
        } catch (_) {}
        return 'navigate';
    }

    function historyLength() {
        try {
            return history.length;
        } catch (_) {
            return 0;
        }
    }

    function rememberDeparture() {
        if (!isChallengeCopy) return;
        try {
            sessionStorage.setItem(RETURN_MARKER_KEY, location.pathname);
        } catch (_) {}
    }

    function consumeDepartureMarker() {
        try {
            const path = sessionStorage.getItem(RETURN_MARKER_KEY);
            sessionStorage.removeItem(RETURN_MARKER_KEY);
            return !isChallengeCopy && path === location.pathname;
        } catch (_) {
            return false;
        }
    }
    function shouldTreatAsTrap(restoredFromCache = false) {
        return (
            isTopWindow() &&
            isRedditHost(location.hostname) &&
            (navType() === 'back_forward' || restoredFromCache) &&
            historyLength() <= CONFIG.maxHistoryLengthForTrap
        );
    }

    function escapeToBlank() {
        document.documentElement?.setAttribute('data-reddit-safari-backfix-action', 'blank-replace');
        setTimeout(() => {
            try {
                location.replace('about:blank');
            } catch (error) {
                log('location.replace failed', String(error));
            }
        }, CONFIG.escapeDelayMs);
    }

    function actOnTrap() {
        const now = Date.now();
        if (actionCount >= CONFIG.maxActionsPerTab) return;
        if (now - lastActionAt < CONFIG.minMsBetweenActions) return;

        actionCount += 1;
        lastActionAt = now;
        escapeToBlank();
    }

    function main(event) {
        const leftChallengeCopy = consumeDepartureMarker();
        if (!leftChallengeCopy || !shouldTreatAsTrap(event?.persisted === true)) return;
        actOnTrap();
    }

    addEventListener('pagehide', rememberDeparture, true);
    main();
    addEventListener('pageshow', main, true);
})();
