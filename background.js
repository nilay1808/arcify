// Arcify — Arc Browser niceties for Chrome.
//
// Feature 1: keyboard shortcut (Cmd+Shift+C) copies the current page URL.
// Feature 2: clicking anything in the bookmarks bar opens it in a new tab.

// A service-worker restart means any pending badge-clear timer died with the
// old worker; never leave a stale badge behind.
chrome.action.setBadgeText({ text: "" });

chrome.runtime.onInstalled.addListener(async (details) => {
  await seedTabUrls();
  if (details.reason !== "install") return;
  // Chrome refuses to auto-assign Cmd/Ctrl+Shift+C because DevTools owns it
  // on every platform, so on first install send the user straight to the
  // binding UI for the one-time manual assignment.
  const commands = await chrome.commands.getAll();
  const copy = commands.find((c) => c.name === "copy-current-url");
  if (copy && !copy.shortcut) {
    chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  }
});

// storage.session is wiped when the browser exits; re-seed restored tabs.
chrome.runtime.onStartup.addListener(() => {
  seedTabUrls();
});

// Record a starting URL for tabs that were already open before the extension
// could observe their navigations. Never overwrites what onCommitted wrote.
async function seedTabUrls() {
  const [tabs, stored] = await Promise.all([
    chrome.tabs.query({}),
    chrome.storage.session.get(null),
  ]);
  const missing = {};
  for (const tab of tabs) {
    const url = tab.url || tab.pendingUrl;
    if (url && !(String(tab.id) in stored)) missing[String(tab.id)] = url;
  }
  if (Object.keys(missing).length > 0) {
    await chrome.storage.session.set(missing);
  }
}

// ---------------------------------------------------------------------------
// Feature 1: copy current URL
// ---------------------------------------------------------------------------

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "copy-current-url") return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const url = tab?.url || tab?.pendingUrl;
  let ok = false;
  if (url) {
    ok = await copyToClipboard(url).catch(() => false);
  }
  flashBadge(ok ? "✓" : "✗", ok ? "#22c55e" : "#ef4444");
});

// Clipboard access needs a DOM and service workers have none, so the write
// happens in an offscreen document. Unlike injecting into the page, this
// works on any page, including chrome:// URLs and the Web Store.
let creatingOffscreen = null;

// Copies are serialized: closing the document after one copy must never
// interleave with another copy's ensure/send (rapid double-press).
let copyChain = Promise.resolve();

function copyToClipboard(text) {
  const run = copyChain.then(async () => {
    await ensureOffscreenDocument();
    try {
      const response = await chrome.runtime.sendMessage({ type: "arcify-copy", text });
      return response?.ok === true;
    } finally {
      // The document exists only for this write; don't keep a renderer alive.
      await chrome.offscreen.closeDocument().catch(() => {});
    }
  });
  copyChain = run.catch(() => {});
  return run;
}

async function ensureOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
  });
  if (contexts.length > 0) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: "offscreen.html",
        reasons: ["CLIPBOARD"],
        justification: "Write the current tab URL to the clipboard",
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

let badgeTimer;

function flashBadge(text, color) {
  clearTimeout(badgeTimer);
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  badgeTimer = setTimeout(() => chrome.action.setBadgeText({ text: "" }), 1500);
}

// ---------------------------------------------------------------------------
// Feature 2: bookmarks open in a new tab
//
// Chrome offers no "bookmark clicked" event, so we watch committed
// navigations for the "auto_bookmark" transition type. When a bookmark
// navigation lands in an existing tab, we send that tab back to the page it
// was on and re-open the bookmark in a new tab next to it.
// ---------------------------------------------------------------------------

// Tabs created moments ago: a middle/Cmd-clicked bookmark or a folder's
// "Open all" already got its own tab, so its first navigation is left alone.
const freshTabs = new Map(); // tabId -> creation timestamp (ms)
const FRESH_TAB_MS = 10_000;

// Last in-flight handler per tab, so a second bookmark click can't
// interleave with the goBack/create dance still running for the first.
const tabQueues = new Map(); // tabId -> Promise

// Tabs where we issued a goBack whose commit hasn't arrived yet. If another
// navigation lands first, it aborted our back-nav and the history index is
// not where the next hijack would assume.
const pendingBack = new Set(); // tabIds

chrome.tabs.onCreated.addListener((tab) => {
  freshTabs.set(tab.id, Date.now());
});

chrome.tabs.onRemoved.addListener((tabId) => {
  freshTabs.delete(tabId);
  pendingBack.delete(tabId);
  // Remove the URL entry only after any queued handler for this tab has
  // settled, or its trailing write would resurrect the key for the session.
  const prev = tabQueues.get(tabId) ?? Promise.resolve();
  tabQueues.delete(tabId);
  prev.finally(() => chrome.storage.session.remove(String(tabId)));
});

function isFreshTab(tabId) {
  const created = freshTabs.get(tabId);
  return created !== undefined && Date.now() - created < FRESH_TAB_MS;
}

// Only hijack navigations away from real web content. (A blocklist of
// new-tab URLs would miss NTP-override extensions, whose chrome-extension://
// pages must keep loading bookmarks in place like the regular new-tab page.)
function isRealPage(url) {
  return /^(https?|file|ftp):/.test(url ?? "");
}

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0) return;
  // Ignore prerendered documents; only track what the tab actually shows.
  if (details.documentLifecycle && details.documentLifecycle !== "active") return;
  const prev = tabQueues.get(details.tabId) ?? Promise.resolve();
  tabQueues.set(details.tabId, prev.then(() => handleCommit(details)).catch(() => {}));
});

async function handleCommit({ tabId, url, transitionType, transitionQualifiers }) {
  // Any commit settles the fate of a goBack we issued: either this is its
  // own forward_back commit, or another navigation aborted it.
  const backWasPending = pendingBack.delete(tabId);

  const isBookmarkClick =
    transitionType === "auto_bookmark" &&
    // Back/forward to a page that originally came from a bookmark keeps the
    // auto_bookmark type; the qualifier tells those (and our own goBack) apart.
    !transitionQualifiers.includes("forward_back") &&
    !isFreshTab(tabId) &&
    // If this navigation aborted our previous goBack, another goBack would
    // land on the previous bookmark, not the user's page. Load in place.
    !backWasPending;

  if (isBookmarkClick) {
    // The last URL this tab showed, persisted in session storage so it
    // survives service-worker restarts.
    const prevUrl = (await chrome.storage.session.get(String(tabId)))[String(tabId)];
    if (isRealPage(prevUrl)) {
      let tab;
      let wentBack = false;
      try {
        tab = await chrome.tabs.get(tabId);
        // goBack first: if it fails there is no history, meaning this tab
        // didn't need rescuing, and nothing has been touched yet.
        pendingBack.add(tabId);
        await chrome.tabs.goBack(tabId);
        wentBack = true;
      } catch {
        // No history to go back to, or the tab vanished: leave it be.
        pendingBack.delete(tabId);
      }
      if (wentBack) {
        try {
          await chrome.tabs.create({
            url,
            active: true,
            index: tab.index + 1,
            windowId: tab.windowId,
            openerTabId: tabId,
          });
        } catch {
          // Never lose the bookmark: open it anywhere, or — if even that
          // fails (e.g. file:// without file access) — restore the
          // navigation goBack just reverted so it still loads in place.
          await chrome.tabs
            .create({ url, active: true })
            .catch(() => chrome.tabs.goForward(tabId).catch(() => {}));
        }
        // The goBack commit (qualifier "forward_back") re-records prevUrl.
        return;
      }
    }
  }

  freshTabs.delete(tabId);
  await chrome.storage.session.set({ [String(tabId)]: url });
}
