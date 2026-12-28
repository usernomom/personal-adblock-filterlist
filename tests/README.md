# Userscript testing

Run the deterministic production-userscript suite with:

~~~powershell
npm ci
npm test
~~~

The jsdom tests in tests/deterministic/ exercise the actual .user.js packages and behavior. These tests are useful for fast regressions but do not establish what an installed script does on a current website.

## Full suite: required for every change

Every change to any userscript must pass the whole suite before it is pushed or called done:

~~~powershell
npm run test:full
~~~

[`tests/run-full-suite.mjs`](run-full-suite.mjs) first checks the header of every changed userscript: the first bytes, a closed block, a name, a version higher than in the compared commit, and update addresses that are the script's own public address. A script that fails is not installed anywhere. The run then goes through the deterministic suite, the iphone-safari-toolkit unit suite, the install of every changed userscript into Violentmonkey in Opera Neon (from the working tree, version verified) and the deploy into Macaque on the iPhone. Every other script in Neon that is older than on `main` is updated from `main`. The live checks come last, each only when the change touches its site: Google in Neon (`tests/live/google-smoke.mjs`) and on the iPhone (`google_regression.py`), and Instacart and Walmart on both (`tests/live/site-check.mjs`). All steps run before failures are reported together; any failure fails the run. A changed script missing from either manager is blocking: complete its one-time installation before rerunning. The iPhone's test tab has the sign-ins of the Safari tab in front. The Google suite needs a tab that is not signed in to Google, such as a private one, because a signed-in user gets direct links and the bridge then has nothing to do. Costco Same-Day and Walmart need a tab that is signed in there. One run cannot meet both, so change a Google script and the Instacart or Walmart script in separate pushes. A change for another site needs its own live check on both devices. Pass `--base <ref>` to change what counts as changed (default `origin/main`).

It is enforced by tracked Git hooks in `.githooks/`, activated by `npm ci`/`npm install` (`prepare` sets `core.hooksPath`): `pre-commit` runs the deterministic suite for any staged userscript, filter-list or test change, and `pre-push` runs the full suite on exactly the pushed commit only when the push changes a userscript. `pre-push` also refuses every direct push to `main` (a branch push, `HEAD:main`, a deletion, or a batch containing `main`); changes reach `main` only through a pull request. The pushed commit must be checked out with no tracked or untracked changes. Never bypass them with `--no-verify`. If the iPhone or Neon cannot be reached, the change is not done.

Every user-reported regression also gets a live case in the relevant live suite, not only a deterministic test, so the same failure cannot pass the full suite again.

From a cloud session (without Opera Neon or the iPhone), use the Home PC bridge to create a clean temporary task checkout of the PC's clone at the same base commit as the cloud clone, following `usernomom/agent-setup/.agents/skills/repo-work/SKILL.md` (Task checkout). Apply the cloud session's uncommitted diff to that checkout and run `node tests/run-full-suite.mjs` there. When it passes, write the 40-character tree hash of the tested tree, with no trailing newline, to the file `git rev-parse --git-path full-suite-pass` names in the cloud clone, then clean up the temporary task checkout as that skill's "Cloud approval, PC-only checks, and PC follow-through" section says. Only then push, with any approval `usernomom/agent-setup/CORE.md` (Repository state) requires. `pre-push` skips the rerun only when the pushed commit's tree matches that hash exactly, so any later change needs a new PC run.

## iPhone troubleshooting

When a problem shows up while browsing, it is troubleshot on the phone with the private [iphone-safari-toolkit](https://github.com/usernomom/iphone-safari-toolkit) (see its README and site notes), against the installed Macaque script on the real site. Each fix adds a deterministic test here and updates the script's `BEHAVIOUR SPEC` comment in the same change. Captured Google DOM is **not** an acceptable physical validation method.

For an already-installed Macaque script, deploy the current working-tree source through the private toolkit rather than using Safari's native `.user.js` interception path:

~~~powershell
$env:USERSCRIPT_REPO = '<path of the working copy>'   # otherwise deploy takes the script from the clone beside the toolkit
Set-Location G:\GitHub\iphone-safari-toolkit
python tests/ios/iphone.py deploy <script.user.js>
~~~

The toolkit updates the existing Macaque record through Remote Manager and fresh-sync verifies the stored source on the phone. If more than one paired iPhone is reachable, pass `--udid <device-udid>`; otherwise use automatic discovery. The repository source remains canonical.

## Commands for one step

Each command prints one line per script or page, names what failed and then exits with 1.

~~~powershell
npm run neon:install -- <script.user.js>          # install or update the working copy in Violentmonkey in Neon, then update every script there that is older than on main
npm run check:sites -- [instacart|walmart] [--neon|--iphone]   # check the installed scripts on the live sites; without arguments, all of them
npm run check:published -- <script.user.js>       # wait up to 6 minutes until the public address serves the working copy's version; without a name, every script
npm run serve:userscripts:lan                     # offer the working copy on the home network
npm run serve:filter-list                         # also open a link on the iPhone that adds the filter list to AdGuard, and wait for its fetch
~~~

`check:sites` reports PASS, FAIL or BLOCKED for each page. BLOCKED means that a robot check, a missing sign-in or an unreachable device stopped the check. When Instacart serves no ad, the check passes and says that hiding was not tested. The iPhone checks only Costco Same-Day for Instacart, because the toolkit cannot confirm a sign-in on instacart.ca.

`npm run test:live` is the live Google check in Neon by itself. It does not substitute for physical Safari validation.

### Home-network server

`serve:userscripts:lan` starts the server in the background on port 8767, proves that a phone can reach every script (Windows Firewall, address, version), prints the addresses and ends. The server stops by itself 4 hours after the last successful check; run the command again to renew them, or with `-- --stop` to end it. While it belongs to another working copy, the command says which one and changes nothing. It serves scripts with no-cache headers and puts its own address into the served download and update addresses; the files keep their GitHub addresses. Requests to `/__userscript_log` are written to a log for temporary development telemetry.

`serve:filter-list` needs two taps on the iPhone: Continue in Safari's warning about the plain http address, then the link. AdGuard then shows the list as "Temporary list from the PC" beside the published one, and both apply. After a revision, run it with `-- --again` and then refresh AdGuard's filters on the iPhone; it reports the new fetch. A fetch by Safari does not count.

Do not use the server or Safari's own `.user.js` route for the normal edit and update loop; that route has added HTML to the stored source. For a new Macaque script, follow the toolkit's one-time manual installation and verify the installed source.
