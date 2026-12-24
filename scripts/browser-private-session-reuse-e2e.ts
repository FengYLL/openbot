import { runBrowserFixture } from "./browser-fixture";

await runBrowserFixture({ name: "private-session-reuse", title: "private session reuse", cases: { exact: 10 } });
