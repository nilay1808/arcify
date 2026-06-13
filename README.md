# Arcify

A Chrome extension that brings a couple of Arc Browser niceties to Google Chrome.

## Features

1. **Copy current URL** — press `Cmd+Shift+C` (Mac) / `Ctrl+Shift+C` (Windows/Linux)
   to copy the URL of the current page. A small "✓ Link copied" pill appears in
   the top-right corner and fades out, Arc-style. On pages where an overlay
   can't be shown (`chrome://`, the Web Store, the PDF viewer), the extension
   icon flashes a green ✓ instead — or a red ✗ if the copy failed.
2. **Bookmarks open in a new tab** — clicking anything in the bookmarks bar (or
   the bookmarks menu) opens it in a new tab at the end of the window and
   switches you to it (like a Cmd+click), instead of replacing the page you're
   on. Clicking a bookmark from an empty new tab still loads in place, like Arc.

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. **Bind the shortcut.** Chrome reserves `Cmd/Ctrl+Shift+C` for DevTools
   "inspect element" on every platform and refuses to hand it to extensions
   automatically, so the extension opens `chrome://extensions/shortcuts` for
   you on first install. Find **Arcify → Copy the URL of the current page**,
   click the field, and press `Cmd+Shift+C` (or `Ctrl+Shift+C`). Your binding
   overrides DevTools.
5. **Pin the icon** (puzzle piece in the toolbar → 📌 next to Arcify) so you
   can see the ✓/✗ feedback badge.

## How it works

- **Copy URL**: the keyboard command wakes the background service worker, which
  reads the active tab's URL and writes it to the clipboard via a short-lived
  offscreen document — so it works on every page, including `chrome://` pages.
  The "Link copied" pill is then injected into the page (the keyboard command
  grants `activeTab`, so no broad host permission is needed). Pages that don't
  accept injected content fall back to the toolbar badge.
- **Bookmarks in new tab**: Chrome has no "bookmark clicked" event. The
  extension watches committed navigations for the `auto_bookmark` transition
  type, then opens the bookmark in a new tab at the end of the window (and
  switches to it, like a Cmd+click), while sending the original tab back to the
  page it was on in the background.

### Known quirks

- A normal click always navigates your current tab first — Chrome offers no way
  to intercept it. The extension opens the new tab and moves focus to it before
  reverting the original tab, so the revert happens off-screen; but the original
  tab does briefly start loading the bookmark before focus jumps. After the
  service worker has been idle (~30s) that first jump can lag a beat while the
  worker wakes.
- The snap-back is a real back navigation, so a page that dislikes being
  revisited (a form-POST result, an expired one-time link) may show a
  "Confirm Form Resubmission" prompt or an error after a bookmark click.
- Middle-click / `Cmd`+click on a bookmark already opens a new tab; the
  extension detects this and doesn't open a second one. Same for a folder's
  "Open all".
- Bookmarks clicked while on a browser page (`chrome://settings`, the
  `chrome://bookmarks` manager, a new-tab override extension, etc.) load in
  place — only real web pages get rescued into a new tab.

## Development

There is no build step. The extension source files are loaded directly by Chrome.
Icons are checked-in PNG assets with `icons/icon.svg` kept as the editable source.

Requires Chrome 116+.

## License

[MIT](LICENSE) © Nilay Sadavarte
