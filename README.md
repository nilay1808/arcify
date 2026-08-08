# Arcify

Arcify is a small Chrome extension that brings three Arc Browser behaviors to
Google Chrome:

- Switch to the previous or next tab with `Cmd+[` or `Cmd+]` on macOS.
- Copy the current page URL with `Cmd+Shift+C` on macOS or `Ctrl+Shift+C` on
  Windows/Linux.
- Open bookmarks in a new tab instead of replacing the page you are viewing.

It is a Manifest V3 extension with no build step. The tab shortcuts require
access to ordinary pages so they can capture bracket key presses, but the
shortcut script does not read or modify page content.

## Install

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this folder.
4. Open `chrome://extensions/shortcuts`.
5. Find **Arcify -> Copy the URL of the current page** and bind it to
   `Cmd+Shift+C` or `Ctrl+Shift+C`.
6. Pin Arcify in the Chrome toolbar if you want to see fallback success/failure
   badges.

Chrome reserves `Cmd/Ctrl+Shift+C` for DevTools, so the shortcut has to be bound
manually after loading the extension.

## Features

### Switch Tabs With Cmd+[ / Cmd+]

With the page focused, press `Cmd+[` to select the previous tab or `Cmd+]` to
select the next one. Switching wraps around at the first and last tab.

Chrome's extension command system does not support bracket keys, so Arcify
captures these shortcuts from a small content script instead. They therefore do
not work while the address bar is focused or on protected pages where Chrome
does not allow extensions to run, including `chrome://` pages, the Chrome Web
Store, and the built-in PDF viewer. On those surfaces, Chrome keeps its normal
Back and Forward behavior. File URLs also require **Allow access to file URLs**
to be enabled for Arcify.

### Copy Current URL

Press the shortcut to copy the active tab's URL. On normal web pages, Arcify
shows a small "Link copied" toast in the top-right corner. On restricted pages
such as `chrome://` pages, the Chrome Web Store, and PDF viewer pages, Arcify
falls back to a toolbar badge instead.

### Open Bookmarks In A New Tab

Clicking a bookmark from the bookmarks bar or bookmarks menu opens that bookmark
in a new active tab at the end of the current window. The original tab is sent
back to the page it was showing before the bookmark click.

Bookmarks clicked from browser pages such as `chrome://settings`, the bookmark
manager, or a new-tab page still load in place.

## Notes

- Chrome does not provide a direct "bookmark clicked" event, so Arcify detects
  bookmark navigations after they start and then rescues them into a new tab.
- A clicked bookmark may briefly start loading in the original tab before focus
  moves to the new tab, especially after the extension's service worker has been
  idle.
- The original tab is restored with a normal back navigation. Pages that dislike
  being revisited, such as form POST results or expired one-time links, may show
  a browser warning or error after the bookmark click.
- Middle-click, `Cmd`-click, and "Open all" bookmark actions already create new
  tabs. Arcify detects those cases and avoids opening duplicates.

## Development

The extension source files are loaded directly by Chrome:

- `manifest.json` defines the extension, permissions, command, and icons.
- `background.js` contains the service worker and all runtime behavior.
- `tab-shortcuts.js` captures `Cmd+[` / `Cmd+]` on ordinary pages.
- `offscreen.html` and `offscreen.js` provide the short-lived clipboard writer.
- `icons/icon.svg` is the editable icon source, with checked-in PNG sizes for
  Chrome.

After editing `background.js`, reload the extension from `chrome://extensions`.
Changes to the offscreen document are picked up on the next copy action.

Requires Chrome 116+.

## License

[MIT](LICENSE) © Nilay Sadavarte
