import { runBrowserFixture } from "./browser-fixture";

await runBrowserFixture({
  name: "fingerprint",
  title: "fingerprint",
  cases: { minimum: 29 },
  quickJs: true,
  fingerprint: true,
});
