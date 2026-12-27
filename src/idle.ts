/**
 * Runs `fn` when the app is idle, at the latest after `timeout` ms. Returns a function that cancels it.
 *
 * `requestIdleCallback` exists in Chromium (WebView2, Tauri on Windows) but not in WebKit
 * (WebKitGTK on Linux, WKWebView on macOS), where calling it throws. There the work is simply
 * put off to a later task, which still keeps it out of the current input event.
 */
export function whenIdle(fn: () => void, timeout: number): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(fn, { timeout });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(fn, Math.min(timeout, 50));
  return () => clearTimeout(id);
}
