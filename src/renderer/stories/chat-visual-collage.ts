import logoUrl from "../src/assets/openbot-logo-production.png?inline";
import takeoverUrl from "./assets/browser-takeover-preview.svg?inline";
import macMockUrl from "./assets/remote-desktop-mac-mock.png?inline";

export const IMAGE_COLLAGE = `<!doctype html>
<html><head>
<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
  figure { margin: 0; display: grid; gap: 6px; }
  figure.wide { grid-column: 1 / -1; }
  img { width: 100%; height: 160px; object-fit: cover; border-radius: var(--radius); border: 1px solid var(--border); background: var(--card); }
  figure.wide img { height: 240px; }
  figcaption { color: var(--muted-foreground); font-size: 12px; }
</style>
</head><body>
<div class="grid">
  <figure class="wide"><img src="${macMockUrl}" alt="Remote desktop on a Mac"><figcaption>Remote desktop, full screen</figcaption></figure>
  <figure><img src="${takeoverUrl}" alt="Browser takeover"><figcaption>Browser takeover</figcaption></figure>
  <figure><img src="${logoUrl}" alt="OpenBot logo" style="object-fit: contain"><figcaption>App logo</figcaption></figure>
</div>
</body></html>`;
