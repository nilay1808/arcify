# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Arcify is a Chrome Manifest V3 extension (no framework, no build step) that brings three Arc Browser behaviors to Chrome:
1. **Previous / next tab** via `Cmd+[` / `Cmd+]` on macOS.
2. **Copy current URL** via a keyboard shortcut.
3. **Bookmarks open in a new tab** instead of replacing the current page.

It targets Chrome 116+ and is loaded unpacked.

## Commands

There is no build, test, or lint tooling — the source files *are* the extension.

- **Load/run:** `chrome://extensions` → enable Developer mode → **Load unpacked** → select this repo. After editing `background.js`, click the reload icon on the extension card (offscreen/HTML changes are picked up on next use).
- **Icons:** `icons/icon{16,32,48,128}.png` are checked-in assets. `icons/icon.svg` is the editable source; there is intentionally no repo-local icon generator.
- **The `Cmd/Ctrl+Shift+C` shortcut must be bound manually** at `chrome://extensions/shortcuts` — Chrome reserves that chord for DevTools and won't auto-assign it. The extension opens that page on first install.

## Architecture

Four runtime contexts, no bundling:

- **`background.js`** — the service worker; all logic lives here. Service workers have no DOM and are killed/restarted aggressively, which drives most of the design below.
- **`tab-shortcuts.js`** — a data-blind content script that captures `Cmd+[` / `Cmd+]` on ordinary pages. Chrome's Commands API does not support bracket keys, so exact shortcuts require page-level key handling and consequently broad site access. It cannot run on protected Chrome surfaces or when focus is in the address bar.
- **`offscreen.html` + `offscreen.js`** — a short-lived offscreen document created only to perform a clipboard write, then immediately closed.
- **`icons/icon.svg` + `icons/icon{16,32,48,128}.png`** — checked-in icon assets, unrelated to runtime.

### Feature 1: previous / next tab shortcuts

`tab-shortcuts.js` listens in the capture phase at `document_start`, suppresses Chrome's normal Back / Forward behavior for the exact unshifted macOS chords, and sends only a direction (`-1` / `1`) to the worker. It never inspects page data. The worker serializes switches per window through `tabSwitchQueues`; without that queue, key repeat can resolve multiple targets from the same still-active tab before the first `tabs.update` finishes. Switching wraps at both ends.

Static content scripts cannot run on `chrome://` pages, the Chrome Web Store, the built-in PDF viewer, or in the address bar. File URLs require the user to enable file access. Do not claim the shortcuts work on those surfaces.

### Feature 2: copy URL (service worker ⇄ offscreen document)

The worker can't touch the clipboard (no DOM), so it spins up an offscreen document and messages it the text. The offscreen doc uses `document.execCommand("copy")` — **not** `navigator.clipboard` — because the doc is never focused and has no user gesture; `execCommand` works there only because of the `clipboardWrite` permission. This path works on *any* page including `chrome://` and the Web Store, where content-script injection would fail.

Key invariant: copies are **serialized** through `copyChain` so closing the offscreen document after one copy never races a second copy's create/send (rapid double-press). `ensureOffscreenDocument` dedupes concurrent creation via `creatingOffscreen`.

**On-page confirmation (Arc-style toast).** On success the worker injects an "✓ Link copied" pill into the top-right of the active tab via `chrome.scripting.executeScript({ func: arcifyToast })` (`showToast`). The `func` runs in the page's isolated world and builds the toast inside a **Shadow DOM** so page CSS can't interfere; it reuses a single host element keyed by id so rapid presses reset rather than stack. The toast itself needs only `scripting` + `activeTab` — the keyboard *command* grants `activeTab` for the tab on trigger, so it adds no site access beyond the tab-shortcut content script. `executeScript` rejects on restricted pages (`chrome://`, Web Store, PDF viewer, `file://` w/o access); the caller catches that and falls back to `flashBadge`. The badge is therefore the *fallback* path, not the normal one, and copy failures (✗) stay badge-only.

### Feature 3: bookmarks in a new tab (the `auto_bookmark` trick)

Chrome exposes **no "bookmark clicked" event**. The worker watches `webNavigation.onCommitted` for `transitionType === "auto_bookmark"`, then emulates a Cmd+click: it **creates the new tab first** (active, appended at the end of the window) so focus jumps there immediately, **then** `goBack`s the original tab in the background so its revert is never seen in the foreground. (Creating-first is gated on `isRealPage(prevUrl)`, which implies the bookmark click added a back-history entry, so the `goBack` will succeed.) This is inherently racy, so several guards coordinate it — when changing this code, preserve all of them:

- **`chrome.storage.session`** maps `tabId → last committed URL` (used as the "page to snap back to"). `session` storage is wiped on browser exit, so `seedTabUrls()` re-seeds open tabs on `onStartup` and `onInstalled`. It never overwrites what `onCommitted` records.
- **`tabQueues`** (tabId → Promise) serializes all commit handling per tab so a second bookmark click can't interleave with the first's goBack/create.
- **`pendingBack`** (Set) tracks tabs with an issued goBack whose commit hasn't landed; if another navigation arrives first it aborted our back-nav, so we must *not* hijack (history index is unknown).
- **`freshTabs`** (tabId → timestamp, 10s window) skips middle-click / `Cmd`+click / "Open all" bookmarks that already got their own tab.
- **`forward_back` qualifier** distinguishes our own goBack (and genuine back/forward to a bookmark-origin page) from a real bookmark click.
- **`isRealPage`** restricts hijacking to `http(s)/file/ftp` URLs only, so browser/NTP-override pages keep loading bookmarks in place.

The badge (`flashBadge`) shows ✓/✗ feedback; the worker clears any stale badge text on startup because a restart kills the pending clear-timer.

## Conventions

- Plain ES modules-free vanilla JS, 2-space indent, heavy explanatory comments on the *why* behind each concurrency guard. Match that density — the non-obvious Chrome-API edge cases are the whole point of the comments.
- Permissions and site access in `manifest.json` are deliberate. The `tab-shortcuts.js` `<all_urls>` match is the narrow implementation that can receive unsupported bracket shortcuts; keep that script data-blind and do not use its access for page inspection. There are still no explicit `host_permissions`: the copy toast relies on the `activeTab` grant from its keyboard command. Adding any other permission or use of broad site access requires justification here.
