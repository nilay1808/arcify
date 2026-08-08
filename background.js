// Arcify — Arc Browser niceties for Chrome.
//
// Feature 1: Cmd+[ / Cmd+] switches to the previous / next tab.
// Feature 2: Cmd+Shift+C copies the current page URL.
// Feature 3: clicking anything in the bookmarks bar opens it in a new tab.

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

// ---------------------------------------------------------------------------
// Feature 1: previous / next tab shortcuts
//
// Chrome's Commands API does not accept bracket keys, so tab-shortcuts.js
// captures the exact chords in ordinary pages and asks the worker to switch
// tabs. Keep switches serialized per window: key repeat can enqueue another
// message before Chrome has finished activating the first target tab.
// ---------------------------------------------------------------------------

const tabSwitchQueues = new Map(); // windowId -> Promise

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "arcify-switch-tab") return;

  const windowId = sender.tab?.windowId;
  const direction = message.direction;
  if (windowId == null || (direction !== -1 && direction !== 1)) return;

  const previous = tabSwitchQueues.get(windowId) ?? Promise.resolve();
  const current = previous
    .then(() => switchToAdjacentTab(windowId, direction))
    .catch(() => false);
  tabSwitchQueues.set(windowId, current);
  current.then((ok) => {
    if (tabSwitchQueues.get(windowId) === current) tabSwitchQueues.delete(windowId);
    sendResponse({ ok });
  });

  // Keep the message channel (and service worker) alive through tabs.update.
  return true;
});

async function switchToAdjacentTab(windowId, direction) {
  const tabs = await chrome.tabs.query({ windowId });
  tabs.sort((a, b) => a.index - b.index);
  const activeIndex = tabs.findIndex((tab) => tab.active);
  if (activeIndex === -1 || tabs.length < 2) return false;

  const targetIndex = (activeIndex + direction + tabs.length) % tabs.length;
  const targetId = tabs[targetIndex].id;
  if (targetId == null) return false;
  await chrome.tabs.update(targetId, { active: true });
  return true;
}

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
// Feature 2: copy current URL
// ---------------------------------------------------------------------------

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "copy-current-url") return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const url = tab?.url || tab?.pendingUrl;
  let ok = false;
  if (url) {
    ok = await copyToClipboard(url).catch(() => false);
  }
  // Prefer the in-page toast on success; fall back to the toolbar badge on
  // restricted pages (chrome://, Web Store, PDF viewer, file:// w/o access)
  // where content can't be injected, and for the failure case.
  const shown = ok && tab?.id != null && (await showToast(tab.id).catch(() => false));
  if (!shown) flashBadge(ok ? "✓" : "✗", ok ? "#22c55e" : "#ef4444");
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

// Arc-style confirmation: a small "Link copied" pill in the top-right of the
// page. The keyboard command grants activeTab for this tab, so we can inject
// without host permissions. Rejects on restricted pages (chrome://, the Web
// Store, the PDF viewer, file:// without access) — the caller falls back to the
// badge there.
async function showToast(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId }, // top frame only by default — no per-iframe toasts
    func: arcifyToast, // runs in the page's isolated world, not the worker
  });
  return true;
}

// Injected into the page; runs in the page context with no access to anything
// above. Reuses one host element keyed by id so a rapid double-press resets the
// existing toast (and its dismiss timer) instead of stacking a second pill. A
// Shadow DOM keeps the page's CSS out and our styles in.
function arcifyToast() {
  const ID = "arcify-toast-host";
  let host = document.getElementById(ID);
  if (!host) {
    host = document.createElement("div");
    host.id = ID;
    host.style.cssText =
      "all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;pointer-events:none;";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        .t{display:flex;align-items:center;gap:8px;padding:10px 14px;border-radius:9999px;
           background:rgba(28,28,30,.92);color:#fff;
           font:500 13px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
           box-shadow:0 6px 24px rgba(0,0,0,.28),0 1px 2px rgba(0,0,0,.2);
           -webkit-backdrop-filter:saturate(1.4) blur(8px);backdrop-filter:saturate(1.4) blur(8px);
           opacity:0;transform:translateY(-8px) scale(.98);
           transition:opacity .18s ease,transform .22s cubic-bezier(.16,1,.3,1);white-space:nowrap;}
        .t.show{opacity:1;transform:none;}
        svg{width:16px;height:16px;flex:0 0 auto;}
        @media (prefers-reduced-motion:reduce){
          .t{transition:opacity .12s linear;transform:none;}.t.show{transform:none;}}
      </style>
      <div class="t">
        <svg viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="3"
             stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l5 5L20 6"/></svg>
        <span>Link copied</span>
      </div>`;
    (document.body || document.documentElement).appendChild(host);
  }
  const toast = host.shadowRoot.querySelector(".t");
  clearTimeout(host.__t); // cancel any pending dismiss (double-press)
  toast.classList.remove("show");
  void toast.offsetWidth; // force reflow so the slide-in replays
  toast.classList.add("show");
  host.__t = setTimeout(() => {
    toast.classList.remove("show");
    host.__t = setTimeout(() => host.remove(), 260); // remove after fade-out
  }, 1800);
}

// ---------------------------------------------------------------------------
// Feature 3: bookmarks open in a new tab
//
// Chrome offers no "bookmark clicked" event, so we watch committed
// navigations for the "auto_bookmark" transition type. When a bookmark
// navigation lands in an existing tab, we open the bookmark in a new tab at the
// end of the window and switch to it (like a Cmd+click), then send the original
// tab back to the page it was on in the background.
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
      let tab = null;
      try {
        tab = await chrome.tabs.get(tabId);
      } catch {
        // Tab vanished mid-flight: nothing to rescue.
      }
      if (tab) {
        // Behave like a Cmd+click: open the bookmark in a NEW tab at the end of
        // the window and switch to it, *then* send the original tab back in the
        // background. Order matters — the user's view jumps straight to the new
        // tab, so they never see the original tab visibly revert. (Going back
        // first would flash the previous page in the foreground.) Chrome
        // currently appends when `index` is omitted, but that default is not
        // part of the documented contract; compute it explicitly.
        pendingBack.add(tabId);
        let opened = false;
        try {
          const createProperties = {
            url,
            active: true,
            windowId: tab.windowId,
            openerTabId: tabId,
          };
          const tabs = await chrome.tabs.query({ windowId: tab.windowId }).catch(() => null);
          if (tabs) createProperties.index = tabs.length;
          await chrome.tabs.create(createProperties);
          opened = true;
        } catch {
          // Never lose the bookmark: open it anywhere it'll take.
          opened = await chrome.tabs
            .create({ url, active: true })
            .then(() => true)
            .catch(() => false);
        }
        if (opened) {
          // Revert the original (now background) tab to where it was. The
          // bookmark click added a history entry, so back is available whenever
          // prevUrl was a real page; if it somehow isn't, the bookmark still
          // lives in the new tab — just drop the pending-back marker.
          // The goBack commit (qualifier "forward_back") re-records prevUrl.
          try {
            await chrome.tabs.goBack(tabId);
            return;
          } catch {
            pendingBack.delete(tabId);
          }
        } else {
          // Couldn't open a new tab anywhere; leave the bookmark loading in the
          // original tab rather than stranding the user on the previous page.
          pendingBack.delete(tabId);
        }
      }
    }
  }

  freshTabs.delete(tabId);
  await chrome.storage.session.set({ [String(tabId)]: url });
}
