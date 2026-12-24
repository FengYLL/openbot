export const SECRET_PARTS = ["stuck-submit", "captcha", "forms", "recording", "passcode", "sign-in-pages"] as const;
export type SecretPart = (typeof SECRET_PARTS)[number];

export const TASK_SCENARIOS = [
  "hidden-code-field",
  "stuck-click-live-view",
  "controls",
  "popups",
  "select-postback",
  "upload-quota",
  "typing-at-focus",
  "late-draw",
  "site-data",
  "takeover-stuck-page",
  "typing-focus",
  "cookie-banner",
  "no-scripts",
] as const;
export type TaskScenario = (typeof TASK_SCENARIOS)[number];

export const SKIP_TASK_SCENARIOS_FLAG = "--skip-task-scenarios";
