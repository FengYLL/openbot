import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SPEECH_SETTINGS, type SelectionSpeechControls, SPEECH_MODEL_ID } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { decodeSelectionSpeech } from "../preload/shortcut-decoding";
import { selectedText } from "./selected-text";
import { SelectionSpeech } from "./selection-speech";

const SECRET = `sk-ant-api03-${"a1B2c3D4".repeat(8)}`;
const shortcut = { code: "KeyR", ctrl: false, alt: true, shift: true, meta: false };
const { speed, voice, elevenLabsVoice, xaiVoice } = DEFAULT_SPEECH_SETTINGS;
const cloudControls: SelectionSpeechControls = {
  modelId: "elevenlabs-flash-v2.5",
  speed,
  voice,
  elevenLabsVoice,
  xaiVoice,
};

vi.stubEnv("TMPDIR", mkdtempSync(join(tmpdir(), "openbot-selection-speech-")));
vi.stubEnv("ELECTRON_RENDERER_URL", "");
let destroy = () => {};
afterEach(() => destroy());

function reader(controls: SelectionSpeechControls | null, keySaved: boolean) {
  const send = vi.fn();
  const url = "openbot-app://app/index.html";
  const webContents = {
    on: vi.fn(),
    send,
    getURL: () => url,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    mainFrame: { url, detached: false, isDestroyed: () => false },
  };
  const window = { webContents, once: vi.fn(), isDestroyed: () => false };
  const audio = { pcm: new Uint8Array(2), sampleRate: 24_000 };
  const speakCloud = vi.fn((_input: { text: string }) => Effect.succeed(audio));
  const speakLocal = vi.fn((_input: { text: string }) => Effect.succeed(audio));
  const notify = vi.fn();
  let press = () => {};
  const speech = new SelectionSpeech({
    available: true,
    getMainWindow: () => window,
    read: () => Effect.succeed("The quick brown fox reads this sentence."),
    popup: null,
    presentMainWindow: vi.fn(),
    locale: () => "en",
    shortcuts: {
      isRegistered: () => false,
      register: (_accelerator: string, activate: () => void) => {
        press = activate;
        return true;
      },
      unregister: vi.fn(),
    },
    heldByAnotherApp: () => false,
    speech: {
      getSettings: () => ({ ...DEFAULT_SPEECH_SETTINGS, modelId: "elevenlabs-v3" }),
      prepareLocalModel: () => Effect.succeed("ready" as const),
      savedKeys: () => ({ elevenlabs: keySaved, xai: false }),
      speakCloud,
      speakLocal,
      noteSelectionReading: vi.fn(),
      setKeepLoaded: vi.fn(),
    },
    notify,
  });
  destroy = () => speech.destroy();
  expect(speech.configure({ shortcut, controls, keepLoaded: false })).toBe("on");
  press();
  return { speech, send, notify, speakCloud, speakLocal };
}

async function readingId(send: ReturnType<typeof reader>["send"]): Promise<number> {
  await vi.waitFor(() => expect(send).toHaveBeenCalled());
  const reading = decodeSelectionSpeech(send.mock.calls[0]?.[1]);
  if (!reading) throw new Error("The reading did not start.");
  return reading.id;
}

it("masks secrets in each part before a cloud provider gets it", async () => {
  const { speech, send, speakCloud, speakLocal } = reader(cloudControls, true);
  await speech.speak({ id: await readingId(send), text: `Use ${SECRET} for the test.` });
  expect(speakCloud).toHaveBeenCalledOnce();
  const sent = JSON.stringify(speakCloud.mock.calls);
  expect(sent).toContain("for the test.");
  expect(sent).not.toContain(SECRET);
  expect(speakLocal).not.toHaveBeenCalled();
});

it("sends a part that cuts plain JSON, and masks a secret in a cut part", async () => {
  const { speech, send, speakCloud } = reader(cloudControls, true);
  const id = await readingId(send);
  const plain = '{"note": "Ada wrote this", "lines": ["The first line",';
  await speech.speak({ id, text: plain });
  await speech.speak({ id, text: `{"note": "Ada wrote this", "key": "${SECRET}",` });
  await speech.speak({ id, text: '{"name": "DB_PASSWORD", "value": "correct horse battery",' });
  const sent = speakCloud.mock.calls.map(([input]) => input.text);
  expect(sent).toHaveLength(3);
  expect(sent[0]).toBe(plain);
  expect(sent[1]).not.toContain(SECRET);
  expect(sent[2]).not.toContain("correct horse battery");
});

it("masks secrets past the JSON scan limit before the reader splits the text", async () => {
  const value = (index: number) => `correct horse ${index} battery`;
  const lines = Array.from({ length: 40 }, (_, index) =>
    JSON.stringify({ id: index, name: "DB_PASSWORD", note: "A note. ".repeat(index), value: value(index) }),
  );
  const read = (text: string) =>
    Effect.runPromise(
      selectedText({ platform: "linux", hasAccessibility: () => true, linuxSelection: async () => text }),
    );
  const text = await read(`First line.\n${lines.join("\n")}`);
  expect(text).toContain("First line.");
  expect(lines.filter((_, index) => text.includes(value(index)))).toEqual([]);
  const plain = Array.from({ length: 40 }, (_, index) => JSON.stringify({ id: index, note: "Ada wrote this." })).join(
    "\n",
  );
  expect(await read(plain)).toBe(plain);
});

it("keeps the text on this computer while the reader has no model choice of its own", async () => {
  const { speech, send, speakCloud, speakLocal } = reader(null, true);
  await speech.speak({ id: await readingId(send), text: "Read this." });
  expect(speakLocal).toHaveBeenCalledOnce();
  expect(speakCloud).not.toHaveBeenCalled();
  expect(send.mock.calls[0]?.[1]).toMatchObject({ modelId: SPEECH_MODEL_ID });
});

it("does not start a cloud reading without a saved key", async () => {
  const { send, notify, speakCloud, speakLocal } = reader(cloudControls, false);
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith({ keyOf: "elevenlabs" }));
  expect(send).not.toHaveBeenCalled();
  expect(speakCloud).not.toHaveBeenCalled();
  expect(speakLocal).not.toHaveBeenCalled();
});
