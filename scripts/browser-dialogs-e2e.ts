import { runBrowserFixture } from "./browser-fixture";

await runBrowserFixture({ name: "dialogs", title: "dialog", cases: { minimum: 50 }, quickJs: true, pagePreload: true });
