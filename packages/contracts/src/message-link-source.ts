const OPENBOT_SOURCE_QUERY = "utm_source=openbot";
const MAIL_RECIPIENT_FIELDS = new Set(["to", "cc", "bcc"]);
const MAIL_TEXT_FIELDS = new Set(["subject", "body"]);
const MAIL_RECIPIENT_UNSAFE = /["\\=&*?[\]\p{Cc}]/u;
const MAIL_TEXT_UNSAFE = /%(?![0-9a-f]{2})|[,'"\\]/giu;
const SECRET_QUERY_PARAMETER =
  /signature|sign|token|hmac|hash|^auth|^session|^sig$|^s$|^h$|^md5$|^expires$|^state$|^code$|^ticket$|^otp$|^key$|^sid$|^x-(amz|goog)-/i;
const PRIVATE_HOST_SUFFIXES = [
  ".local",
  ".localhost",
  ".internal",
  ".lan",
  ".home.arpa",
  ".home",
  ".corp",
  ".intranet",
  ".test",
  ".invalid",
  ".example",
];

export function withOpenBotSource(address: string): string {
  const url = URL.parse(address);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return address;
  const names = [...url.searchParams.keys()];
  if (
    !publicHostname(url.hostname) ||
    names.some((name) => name.toLowerCase() === "utm_source" || SECRET_QUERY_PARAMETER.test(name))
  )
    return address;
  url.search = url.search ? `${url.search}&${OPENBOT_SOURCE_QUERY}` : `?${OPENBOT_SOURCE_QUERY}`;
  return url.toString();
}

export function mailLinkAddress(address: string): string | null {
  const link = /^mailto:([^?#]*)(?:\?([^#]*))?/iu.exec(parsedUrl(address)?.href ?? "");
  if (!link) return null;
  const [, recipients = "", query = ""] = link;
  if (recipients.startsWith("/") || !safeMailRecipients(recipients)) return null;
  const fields: string[] = [];
  for (const pair of query.split("&")) {
    const [encodedName = ""] = pair.split("=", 1);
    const name = decodedMailPart(encodedName)?.toLowerCase() ?? "";
    const value = pair.slice(encodedName.length + 1);
    if (MAIL_RECIPIENT_FIELDS.has(name)) {
      if (!safeMailRecipients(value)) return null;
      fields.push(`${name}=${value}`);
    } else if (MAIL_TEXT_FIELDS.has(name)) {
      fields.push(`${name}=${encodedMailText(value)}`);
    }
  }
  return `mailto:${recipients}${fields.length > 0 ? `?${fields.join("&")}` : ""}`;
}

function safeMailRecipients(value: string): boolean {
  const recipients = decodedMailPart(value);
  return recipients !== null && !MAIL_RECIPIENT_UNSAFE.test(recipients);
}

function encodedMailText(value: string): string {
  return value.replace(
    MAIL_TEXT_UNSAFE,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
}

function parsedUrl(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

function decodedMailPart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function publicHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  return (
    name.includes(".") &&
    !name.startsWith("[") &&
    !/^\d+(\.\d+){3}$/.test(name) &&
    !PRIVATE_HOST_SUFFIXES.some((suffix) => name.endsWith(suffix))
  );
}
