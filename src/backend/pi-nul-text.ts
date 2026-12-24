import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { WITHOUT_NUL_SOURCE } from "./nul-text";
import { providerCall } from "./provider-client-effects";

const EXTENSION = `${WITHOUT_NUL_SOURCE}
export default function (pi) {
  pi.on("before_provider_request", (event) => {
    const payload = withoutNul(event.payload);
    return payload === event.payload ? undefined : payload;
  });
}
`;

export const writePiNulTextExtension = Effect.fn("PiNulText.writeExtension")(function* (folder: string) {
  const path = join(folder, "nul-text.mjs");
  yield* providerCall(() => writeFile(path, EXTENSION, { mode: 0o600 }));
  return path;
});
