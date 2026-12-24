import { sourceText } from "@openbot/i18n/source";
import { registerSecretValue } from "@openbot/logging";
import { describe, expect, it } from "vitest";
import { claudeSignInFailure } from "./claude-sign-in-failure";

const STATE = "xyzSTATE987654321";
const CODE = "abcCODE123456789";
const CHALLENGE = "Qw-_9zQw-_9zQw-_9zQw-_9zQw-_9zQw-_9zQw-_9z1";
const PAGE = `https://claude.com/cai/oauth/authorize?code=true&code_challenge=${CHALLENGE}&state=${STATE}`;
const PROGRESS = `Opening browser to sign in…\nIf the browser didn't open, visit:\n${PAGE}\nPaste code here if prompted > `;
const framed = (reason: string) => sourceText("error.provider.acpSignInFailedReason", { reason });

function shown(errors: string | null): string | null {
  return claudeSignInFailure(`${PROGRESS}${errors ?? ""}`, errors);
}

describe("claudeSignInFailure", () => {
  it("shows the reason of Claude Code and not its progress text", () => {
    expect(shown("Couldn't log in: Request failed with status code 400\n")).toBe(
      framed("Request failed with status code 400"),
    );
    expect(shown("Warning: slow disk\nCouldn't log in: Invalid state parameter\nTry again later.\n")).toBe(
      framed("Invalid state parameter"),
    );
    expect(shown("Login blocked: your organization's policy could not be loaded.\n")).toBe(
      framed("Login blocked: your organization's policy could not be loaded."),
    );
    expect(shown("Couldn't log in: Request failed (see https://claude.example/help)\n")).toBe(framed("Request failed"));
  });

  it("keeps an error name and drops a runtime warning", () => {
    for (const name of ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "oauth_org_not_allowed_for_this_account"])
      expect(shown(`Couldn't log in: ${name}`)).toBe(framed(name));
    const warning =
      "(node:123) Warning: The punycode module is deprecated.\n(Use `node --trace-deprecation` to show)\n";
    expect(shown(warning)).toBeNull();
    expect(shown(`${warning}Login blocked: ask your admin.`)).toBe(framed("Login blocked: ask your admin."));
  });

  it("removes links, codes and state values", () => {
    for (const errors of [
      `Couldn't log in: Request to ${PAGE} failed`,
      `Couldn't log in: \u001b]8;;${PAGE}\u0007${PAGE}\u001b]8;;\u0007 failed`,
      `Couldn't log in: callback had code=${CODE}&state=${STATE} and failed`,
      `Couldn't log in: {"code":"${CODE}","state":"${STATE}"} failed`,
      `Couldn't log in: refused ${CHALLENGE}#${STATE} and failed`,
      `Couldn't log in: callback state: ${STATE} failed`,
      `Couldn't log in: callback state%3D${STATE}%26code%3D${CODE} failed`,
      `Couldn't log in: {\\"code\\":\\"${CODE}\\",\\"state\\":\\"${STATE}\\"} failed`,
    ]) {
      const message = shown(errors);
      expect(message).toContain("failed");
      for (const secret of [STATE, CODE, CHALLENGE, "claude.com", "\u001b", "\u0007"])
        expect(message).not.toContain(secret);
    }
  });

  it("masks a known key format and a saved secret", () => {
    registerSecretValue("magpie-token-18072");
    const message = shown("Couldn't log in: key sk-ant-abcdefgh1234 and magpie-token-18072 refused");
    expect(message).toBe(framed("key [redacted] and [redacted] refused"));
    const long = `Magpie7Secret/${"Ab3".repeat(14)}+tail99Zx`;
    registerSecretValue(long);
    expect(shown(`Couldn't log in: proxy refused ${long} now`)).toBe(framed("proxy refused [redacted] now"));
  });

  it("gives no reason after a timeout, a crash, or when only a link or a code is left", () => {
    expect(shown(null)).toBeNull();
    expect(shown("")).toBeNull();
    expect(
      shown("/opt/claude/cli.js:12\n  throw error\nTypeError: x\n    at run (/opt/claude/cli.js:12:3)\n"),
    ).toBeNull();
    expect(shown(`${PAGE}\n`)).toBeNull();
    expect(shown(`${CHALLENGE}\n`)).toBeNull();
  });

  it("keeps the Mac Keychain text first", () => {
    expect(shown("Couldn't log in: Couldn't save your login. Try logging in again.")).toBe(
      sourceText("error.provider.claudeLoginNotSaved"),
    );
  });

  it("limits the length of the reason", () => {
    expect(shown(`Couldn't log in: ${"no answer ".repeat(100)}`)?.length).toBeLessThan(framed("").length + 201);
  });
});
