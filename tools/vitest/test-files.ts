export const NODE_TESTS = [
  "src/backend/**/*.test.ts",
  "src/main/**/*.test.ts",
  "src/preload/**/*.test.ts",
  "src/renderer/**/*.test.ts",
  "scripts/**/*.test.ts",
  "packages/logging/**/*.test.ts",
  "apps/mobile/src/**/*.test.ts",
];

export const RENDERER_TESTS = ["src/renderer/**/*.test.tsx"];

export const DOM_TESTS = ["**/*.dom.test.ts"];

export const INPUTS_OF_EVERY_TEST = [
  "**/bun.lock",
  "**/bunfig.toml",
  "**/.nvmrc",
  "**/patches/**",
  "**/tsconfig*.json",
  "**/vitest.config.ts",
  "**/tools/vitest/**",
  "**/src/renderer/src/setupTests.ts",
];

export const EXCLUDED_TESTS = [
  "apps/auth-api/**",
  "tests/visual/**",
  ".openbot-build/**",
  "**/.worktrees/**",
  "**/.claude/worktrees/**",
  "**/.codex/**",
];
