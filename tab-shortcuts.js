// Chrome's Commands API cannot register bracket keys, so capture these two
// chords before the page (or Chrome's Back / Forward defaults) handles them.
// This script deliberately reads no page content.

window.addEventListener(
  "keydown",
  (event) => {
    if (
      !event.isTrusted ||
      !event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }

    let direction;
    if (event.key === "[" || event.code === "BracketLeft") {
      direction = -1;
    } else if (event.key === "]" || event.code === "BracketRight") {
      direction = 1;
    } else {
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    chrome.runtime
      .sendMessage({ type: "arcify-switch-tab", direction })
      .catch(() => {});
  },
  true,
);
