// Runs in the offscreen document. navigator.clipboard is unavailable here
// because the document is never focused; execCommand("copy") works thanks to
// the clipboardWrite permission (no user gesture reaches this context).
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "arcify-copy") return;
  const textarea = document.getElementById("text");
  textarea.value = message.text;
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.value = "";
  sendResponse({ ok });
});
