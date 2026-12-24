// @vitest-environment node

import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAGE_FILE_LIMIT } from "@openbot/contracts/chat-visual";
import { afterEach, describe, expect, it } from "vitest";
import { FilePreviewPages } from "./file-preview-pages";

const html = new TextEncoder().encode("<main>Preview</main><script>showPreview()</script>");

function previewFixture(capacity?: number) {
  const store = new FilePreviewPages(capacity);
  function publish(content = html) {
    const address = store.add("text/html", content, store.generation);
    if (!address) throw new Error("Expected an HTML preview address.");
    return new URL(address);
  }
  function fetchPage(url: URL, method = "GET") {
    return store.response(new Request(url.href, { method }));
  }
  return { store, publish, fetchPage };
}

describe("workspace preview protocol", () => {
  it("isolates scripts and resolves document fragments only for a registered page", async () => {
    const { store, publish, fetchPage } = previewFixture();
    const document = publish();
    expect(store.get(document)).toEqual(html);
    const result = await fetchPage(document);
    expect(result.headers.get("content-security-policy")).toBe("sandbox allow-scripts allow-forms");
    expect(result.headers.has("access-control-allow-origin")).toBe(false);
    expect(await result.text()).toContain("showPreview()");
    expect(store.get(new URL("#theme=dark", document))).toEqual(html);

    const blocked = [
      new URL("unknown", document),
      new URL("/etc/passwd", document),
      new URL("%2e%2e%2fprivate.html", document),
      new URL(`openbot-visual://file${document.pathname}`),
      new URL("?path=/private.html", document),
    ];
    for (const url of blocked) {
      expect(store.get(url), url.href).toBeUndefined();
      expect((await fetchPage(url)).status, url.href).toEqual(404);
    }
  });

  it("applies both the HTML size limit and the media type check before reserving space", () => {
    const { store, publish } = previewFixture(1);
    const oversized = new Uint8Array(PAGE_FILE_LIMIT + 1);
    for (const [type, content] of [
      ["image/svg+xml", html],
      ["text/plain", html],
      ["text/html", oversized],
    ] as const) {
      expect(store.add(type, content, store.generation), type).toBeUndefined();
    }
    expect(store.get(publish())).toEqual(html);
  });

  it("copies the input and waits for an explicit release when full", () => {
    const { store, publish } = previewFixture(2);
    const source = new Uint8Array(html);
    const first = publish(source);
    source.fill(0);
    const second = publish();
    expect(store.get(first)).toEqual(html);
    expect(store.add("text/html", html, store.generation)).toBeUndefined();
    for (const url of [first, second]) expect(store.get(url)).toEqual(html);
    store.release(first.href);
    expect(store.get(first)).toBeUndefined();
    expect(store.get(publish())).toEqual(html);
    expect(store.get(second)).toEqual(html);
  });

  it("returns 404 for POST and for GET after release", async () => {
    const { store, publish, fetchPage } = previewFixture();
    const url = publish();
    expect((await fetchPage(url, "POST")).status).toEqual(404);
    store.release(url.href);
    expect((await fetchPage(url)).status).toEqual(404);
  });

  it("reclaims the last slot and revokes each URL on renderer replacement", async () => {
    const { store, publish, fetchPage } = previewFixture(1);
    for (let count = 10; count > 0; count--) {
      const current = publish();
      expect((await fetchPage(current)).status).toEqual(200);
      store.clear();
      expect((await fetchPage(current)).status).toEqual(404);
    }
  });

  it("ignores delayed completion and repeated release from a previous renderer", async () => {
    const { store, publish, fetchPage } = previewFixture(1);
    const pending = store.generation;
    const stale = publish();
    store.clear();
    store.clear();
    expect(store.add("text/html", html, pending)).toBeUndefined();
    const live = publish();
    for (let i = 0; i < 2; i++) store.release(stale.href);
    expect((await fetchPage(live)).status).toEqual(200);
  });

  describe("files next to a local HTML file (#11088)", () => {
    let root: string | undefined;
    afterEach(async () => {
      if (root) await rm(root, { recursive: true, force: true });
      root = undefined;
    });

    async function reviewFolder() {
      root = await realpath(await mkdtemp(join(tmpdir(), "openbot-preview-")));
      const folder = join(root, "review");
      await mkdir(join(folder, "images"), { recursive: true });
      await mkdir(join(folder, ".state"));
      await writeFile(join(folder, "images", "01 \u5ba1.png"), "png");
      await writeFile(join(folder, "style.css"), "img{width:1px}");
      await writeFile(join(folder, ".hidden.png"), "hidden");
      await writeFile(join(folder, ".state", "token.png"), "token");
      await writeFile(join(folder, "config.js"), "const key = 'secret';");
      await writeFile(join(root, "outside.png"), "outside");
      await symlink(join(root, "outside.png"), join(folder, "escape.png"));
      await symlink(join(folder, ".state", "token.png"), join(folder, "alias.png"));
      return folder;
    }

    it("serves images and styles under the folder at the page address, with a base for relative links", async () => {
      const pages = new FilePreviewPages();
      const address = pages.add("text/html", html, pages.generation, await reviewFolder()) ?? "";
      expect(await (await pages.response(new Request(address))).text()).toContain(`<base href="${address}/">`);
      const image = await pages.response(new Request(new URL("images/01%20%E5%AE%A1.png", `${address}/`).href));
      expect(image.status).toBe(200);
      expect(image.headers.get("Content-Type")).toBe("image/png");
      expect(image.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(image.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(await image.text()).toBe("png");
      const style = await pages.response(new Request(`${address}/style.css?v=2`));
      expect(style.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
    });

    it("refuses paths outside the folder, hidden files, links that leave the folder and other file types", async () => {
      const pages = new FilePreviewPages();
      const address = pages.add("text/html", html, pages.generation, await reviewFolder()) ?? "";
      for (const path of [
        "../outside.png",
        "%2e%2e/outside.png",
        "images/..%2f..%2foutside.png",
        "images%5c..%5c..%5coutside.png",
        "escape.png",
        "alias.png",
        ".hidden.png",
        ".state/token.png",
        "config.js",
        "images",
        "images//01.png",
        "missing.png",
      ]) {
        const response = await pages.response(new Request(`${address}/${path}`));
        expect(response.status, path).toBe(404);
      }
      expect((await pages.response(new Request(`${address}/style.css`, { method: "POST" }))).status).toBe(404);
      pages.release(address);
      expect((await pages.response(new Request(`${address}/style.css`))).status).toBe(404);
    });

    it("gives no files and no base to a page without a folder, or to a page with its own base address", async () => {
      const pages = new FilePreviewPages();
      const folder = await reviewFolder();
      const plain = pages.add("text/html", html, pages.generation) ?? "";
      expect(await (await pages.response(new Request(plain))).text()).not.toContain("<base");
      expect((await pages.response(new Request(`${plain}/style.css`))).status).toBe(404);
      const own = new TextEncoder().encode('<head><base href="https://example.com/"></head><img src="a.png">');
      const based = pages.add("text/html", own, pages.generation, folder) ?? "";
      const text = await (await pages.response(new Request(based))).text();
      expect(text).not.toContain(`<base href="${based}/">`);
      expect(text).toContain('<base href="https://example.com/">');
      const target = new TextEncoder().encode('<head><base target="_blank"></head><img src="a.png">');
      const targeted = pages.add("text/html", target, pages.generation, folder) ?? "";
      expect(await (await pages.response(new Request(targeted))).text()).toContain(`<base href="${targeted}/">`);
    });
  });
});
