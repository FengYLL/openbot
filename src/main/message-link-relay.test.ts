import { describe, expect, it } from "vitest";
import { openHttpLink, openMessageLink } from "./message-link-relay";

async function opened(link: string): Promise<string | null> {
  let address: string | null = null;
  try {
    await openMessageLink(link, true, async (url) => {
      address = url;
    });
  } catch {
    return null;
  }
  return address;
}

describe("a link from an agent reply that goes to the operating system", () => {
  it("opens a mail draft with its recipients, subject and text", async () => {
    const draft =
      "mailto:o'brien@example.com,bob+tag@example.com?cc=Ann%20%3Cann@example.com%3E&subject=Hello&body=Hi%0Ayou";
    expect(await opened(draft)).toBe(draft);
    expect(await opened("mailto:a@b.co?Body=Hi,%20it's%20100%%20\\o/")).toBe(
      "mailto:a@b.co?body=Hi%2C%20it%27s%20100%25%20%5Co/",
    );
  });

  it.each([
    ["mailto:a@b.co?subject=x&attach=/etc/passwd", "mailto:a@b.co?subject=x"],
    ["mailto:a@b.co?subject=x#&attach=/etc/passwd", "mailto:a@b.co?subject=x"],
    ["mailto:a@b.co?subject=x,attachment=/etc/passwd", "mailto:a@b.co?subject=x%2Cattachment=/etc/passwd"],
    ["mailto:a@b.co?subject=x\\0054attachment=/etc/passwd", "mailto:a@b.co?subject=x%5C0054attachment=/etc/passwd"],
    ["mailto:a@b.co?body='x',attachment=/etc/passwd", "mailto:a@b.co?body=%27x%27%2Cattachment=/etc/passwd"],
  ])("gives the mail app no attachment from %s", async (link, address) => {
    expect(await opened(link)).toBe(address);
  });

  it.each([
    "mailto:a@b.co&attach=/etc/passwd",
    "mailto://a@b.co&attach=/etc/passwd",
    "mailto://a@b.co&attach=/etc/passwd?subject=Hello",
    "mailto://a@b.co%27,attachment=%27/etc/passwd",
    "mailto:/a@b.co",
    "mailto:a@b.co%27,attachment=%27/etc/passwd",
    "mailto:a@b.co?cc=x%27,attachment=%27/etc/passwd",
    "mailto:a@b.co?bcc=x\\x27,attachment\\x3d/etc/passwd",
    "mailto:a@b.co?to=/etc/pass*",
    "file:///etc/passwd",
    "javascript:alert(1)",
  ])("refuses %s", async (link) => {
    expect(await opened(link)).toBeNull();
  });

  it("keeps mail links out of the general link opener", () => {
    expect(() => openHttpLink("mailto:a@b.co", async () => undefined)).toThrow();
  });
});
