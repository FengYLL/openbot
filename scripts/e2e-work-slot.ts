const E2E_SCRIPT = /-(?:e2e|smoke|bench)\.ts$/u;

if (!process.env.CI && E2E_SCRIPT.test(process.argv[1] ?? "")) {
  const { takeWorkSlot } = await import("./work-slots");
  await takeWorkSlot("e2e");
}

export {};
