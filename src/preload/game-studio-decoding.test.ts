import { describe, expect, it } from "vitest";
import { decodeGameEngineStatus, decodeGameFullScreen } from "./game-studio-decoding";

describe("App Studio payloads", () => {
  it("accepts only a boolean for the full screen state of a game window", () => {
    expect(decodeGameFullScreen(true)).toBe(true);
    expect(decodeGameFullScreen(false)).toBe(false);
    for (const value of [undefined, null, 1, "true", {}]) expect(() => decodeGameFullScreen(value)).toThrow();
  });

  it("rejects a malformed game engine status", () => {
    const status = { downloading: 0.5, building: ["agent-1"], problems: { "agent-1": "offline" } };
    expect(decodeGameEngineStatus(status)).toEqual(status);
    for (const value of [null, {}, { ...status, building: "agent-1" }, { ...status, problems: { "agent-1": "other" } }])
      expect(() => decodeGameEngineStatus(value)).toThrow();
  });
});
