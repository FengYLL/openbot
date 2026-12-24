import type {
  AvatarHue,
  SetupAgentRole,
  SetupAgentSuggestion,
  SetupHistorySummary,
  SetupHistoryTool,
} from "@openbot/contracts/ipc";
import type { AppFormat, AppTextKey, AppTranslate } from "@openbot/i18n";
import { avatarSeedForFace } from "@openbot/ui/bloub-avatar";
import type { OnboardingFocus } from "./first-run-profile";

const octopus = { shape: "poulpe", expression: "neutre", avatarHue: 320 } as const;
const ghost = { shape: "fantome", expression: "surpris", avatarHue: 245 } as const;
const cloud = { shape: "nuage", expression: "attentif", avatarHue: 55 } as const;
const square = { shape: "carre", expression: "curieux", avatarHue: 185 } as const;
const jellyfish = { shape: "meduse", expression: "excite", avatarHue: 30 } as const;
const portraits = [octopus, ghost, cloud, square, jellyfish] as const;

export const specialistFaces = portraits.map((face) => ({
  avatarHue: face.avatarHue,
  avatarSeed: avatarSeedForFace("setup-team-loading", face),
}));

export type SpecialistRole = SetupAgentRole;

const roles = {
  debug: {
    name: "Patch",
    portrait: octopus,
    copy: "onboarding.history.debug",
    instruction:
      "Reproduce the failure, isolate its cause and suggest the smallest reliable fix. Confirm it with a regression check. Separate evidence from guesses.",
  },
  build: {
    name: "Kit",
    portrait: square,
    copy: "onboarding.history.build",
    instruction:
      "Turn a feature request into a small implementation. Check the existing design and conventions first. Include the main failure cases and verify the result.",
  },
  review: {
    name: "Iris",
    portrait: ghost,
    copy: "onboarding.history.review",
    instruction:
      "Read the change in context. List reproducible problems in order of impact, with a location and a concrete correction for each. Avoid style-only feedback.",
  },
  test: {
    name: "Quinn",
    portrait: square,
    copy: "onboarding.history.test",
    instruction:
      "Check the highest-risk paths first. Include a normal case, a boundary and a recovery path. Use the existing test tools. Report what actually ran.",
  },
  design: {
    name: "Pixel",
    portrait: octopus,
    copy: "onboarding.history.design",
    instruction:
      "Inspect the relevant screens and shared controls. Check spacing, hierarchy, legibility, focus and motion. Verify changes in narrow and wide layouts.",
  },
  ship: {
    name: "Pilot",
    portrait: ghost,
    copy: "onboarding.history.ship",
    instruction:
      "Check a release against its target environment. Identify blockers, deployment steps, verification and rollback. Wait for explicit approval before a release.",
  },
  data: {
    name: "Delta",
    portrait: square,
    copy: "onboarding.history.data",
    instruction:
      "Inspect the data definitions and catch missing or duplicate values. Show the calculation, the main change and its limits. Use a chart when it will help.",
  },
  automate: {
    name: "Loop",
    portrait: octopus,
    copy: "onboarding.history.automate",
    instruction:
      "Find the repetitive steps. Define the trigger, inputs, safe retries and stop condition. Show a dry run before proposing activation.",
  },
  research: {
    name: "Atlas",
    portrait: jellyfish,
    copy: "onboarding.history.research",
    instruction:
      "Compare options against the same criteria. Verify important claims with primary sources, link evidence and state uncertainties before the recommendation.",
  },
  write: {
    name: "Quill",
    portrait: cloud,
    copy: "onboarding.history.write",
    instruction:
      "Turn notes into a draft for the intended reader. Preserve the author's voice and facts. Flag missing information instead of inventing details.",
  },
  inbox: {
    name: "Relay",
    portrait: ghost,
    copy: "onboarding.history.inbox",
    instruction:
      "Group messages by urgency and requested action. Draft concise replies with the next step. Leave drafts for review until the user asks to send them.",
  },
  plan: {
    name: "Milo",
    portrait: octopus,
    copy: "onboarding.history.plan",
    instruction:
      "Separate decisions from open questions. Make an ordered list of tasks, owners, due dates and dependencies. Mark unknowns instead of guessing.",
  },
  language: {
    name: "Lumi",
    portrait: ghost,
    copy: "onboarding.history.language",
    instruction:
      "Adapt meaning, tone and terminology to the target audience. Preserve product names, placeholders and formatting. Flag ambiguous wording.",
  },
  marketing: {
    name: "Nova",
    portrait: cloud,
    copy: "onboarding.history.marketing",
    instruction:
      "Identify the audience and objective. Propose a short campaign with copy and a measurable outcome for each channel. Wait for approval before publishing.",
  },
  shop: {
    name: "Cargo",
    portrait: square,
    copy: "onboarding.history.shop",
    instruction:
      "Check orders, stock and product pages of the online store. List what needs attention first. Ask the user to sign in when the store needs it. Do not change a product, price or order without approval.",
  },
  sales: {
    name: "Penny",
    portrait: jellyfish,
    copy: "onboarding.history.sales",
    instruction:
      "Compare sales with the previous period and list invoices that are not paid. Show where each number comes from. Say which data is missing. Do not contact a customer without approval.",
  },
} as const satisfies Record<
  SpecialistRole,
  { name: string; portrait: (typeof portraits)[number]; copy: AppTextKey; instruction: string }
>;

const jobs = {
  debug: "onboarding.history.job.debug",
  build: "onboarding.history.job.build",
  review: "onboarding.history.job.review",
  test: "onboarding.history.job.test",
  design: "onboarding.history.job.design",
  ship: "onboarding.history.job.ship",
  data: "onboarding.history.job.data",
  automate: "onboarding.history.job.automate",
  research: "onboarding.history.job.research",
  write: "onboarding.history.job.write",
  inbox: "onboarding.history.job.inbox",
  plan: "onboarding.history.job.plan",
  language: "onboarding.history.job.language",
  marketing: "onboarding.history.job.marketing",
  shop: "onboarding.history.job.shop",
  sales: "onboarding.history.job.sales",
} as const satisfies Record<SpecialistRole, AppTextKey>;

const startingRoles = {
  shop: ["shop", "marketing", "sales"],
  social: ["marketing", "research", "write"],
  sales: ["sales", "data", "plan"],
  daily: ["plan", "research", "write"],
  coding: ["build", "debug", "review"],
  writing: ["write", "research", "language"],
  email: ["inbox", "write", "plan"],
  research: ["research", "data", "write"],
  other: ["plan", "research", "write"],
} as const satisfies Record<OnboardingFocus | "other", readonly SpecialistRole[]>;

const followUpRole = {
  debug: "test",
  build: "review",
  review: "test",
  test: "debug",
  design: "build",
  ship: "automate",
  data: "research",
  automate: "plan",
  research: "write",
  write: "language",
  inbox: "plan",
  plan: "automate",
  language: "write",
  marketing: "write",
  shop: "marketing",
  sales: "data",
} as const satisfies Record<SpecialistRole, SpecialistRole>;

const SUGGESTION_COUNT = 3;

interface SpecialistMatch {
  role: SpecialistRole;
  count: number;
  tools: readonly SetupHistoryTool[];
  generated?: SetupAgentSuggestion;
}

function historyMatches(
  summary: SetupHistorySummary | null,
  generated: readonly SetupAgentSuggestion[],
): SpecialistMatch[] {
  if (generated.length) return generated.map((agent) => ({ ...agent, tools: [], generated: agent }));
  return summary?.matches ?? [];
}

function templateSpecialist({ role, tools }: SpecialistMatch, t: AppTranslate, format: AppFormat) {
  const { name, copy, instruction } = roles[role];
  const intro = t(copy);
  return {
    name,
    intro,
    job: t(jobs[role]),
    description: tools.length ? t("onboarding.history.label", { name: format.list(tools), detail: intro }) : intro,
    instruction: tools.length
      ? `${instruction}\nAdapt examples and checks to ${tools.join(" and ")} when relevant. Do not assume access to these tools.`
      : instruction,
    seedId: templateSeedId(role),
  };
}

function generatedSpecialist({ role, name, job, intro, instruction }: SetupAgentSuggestion) {
  return { name, intro, job, description: intro, instruction, seedId: generatedSeedId(role) };
}

export function suggestedSpecialists(
  summary: SetupHistorySummary | null,
  generated: readonly SetupAgentSuggestion[],
  focuses: readonly OnboardingFocus[],
  t: AppTranslate,
  format: AppFormat,
) {
  const found = historyMatches(summary, generated).slice(0, SUGGESTION_COUNT);
  const leads: SpecialistRole[] = focuses.map((focus) => startingRoles[focus][0]);
  const goalMissing = leads.length > 0 && !found.some((item) => leads.includes(item.role));
  const history = goalMissing ? found.slice(0, SUGGESTION_COUNT - 1) : found;
  const matches: SpecialistMatch[] = [...history];
  const names = new Set(history.map((item) => (item.generated?.name ?? roles[item.role].name).toLowerCase()));
  const goals = focuses.length ? focuses.map((focus) => startingRoles[focus]) : [startingRoles.other];
  const related = history.map((item) => followUpRole[item.role]);
  for (const role of [...goals.map(([lead]) => lead), ...related, ...goals.flat()]) {
    if (matches.length === SUGGESTION_COUNT) break;
    if (matches.some((item) => item.role === role) || names.has(roles[role].name.toLowerCase())) continue;
    const source = history.find((item) => followUpRole[item.role] === role);
    matches.push({ role, count: 0, tools: source?.tools.slice(0, 1) ?? [] });
  }
  const preferred = matches.map(({ role }) => roles[role].portrait);
  const spares = portraits.filter((portrait) => !preferred.includes(portrait));
  const suggestions = matches.map((match, index) => {
    const { portrait } = roles[match.role];
    const face = preferred.indexOf(portrait) === index ? portrait : (spares.shift() ?? portrait);
    const { job, seedId, ...profile } = match.generated
      ? generatedSpecialist(match.generated)
      : templateSpecialist(match, t, format);
    return {
      role: match.role,
      count: match.count,
      specialist: { ...profile, avatarHue: face.avatarHue, avatarSeed: avatarSeedForFace(seedId, face) },
      label: t("onboarding.history.label", { name: job, detail: profile.name }),
      description: profile.description,
    };
  });
  const fitsGoal = (role: SpecialistRole) => Number(leads.includes(role));
  return suggestions.toSorted((first, second) => fitsGoal(second.role) - fitsGoal(first.role));
}

export interface FirstRunSpecialist {
  name: string;
  avatarHue: AvatarHue;
  avatarSeed: string;
  description: string;
  intro: string;
  instruction?: string | undefined;
}

const specialistRoles = Object.keys(roles).filter((role): role is SpecialistRole => role in roles);

const templateSeedId = (role: SpecialistRole) => `setup-${role}`;
const generatedSeedId = (role: SpecialistRole) => `setup-history-${role}`;

function roleOfSeed(seed: string, seedId: (role: SpecialistRole) => string) {
  return specialistRoles.find((role) => {
    const id = seedId(role);
    return seed.startsWith(`${id}:`) && portraits.some((face) => avatarSeedForFace(id, face) === seed);
  });
}

export function specialistRole(seed: string): SpecialistRole | undefined {
  return roleOfSeed(seed, templateSeedId) ?? roleOfSeed(seed, generatedSeedId);
}

export function isSuggestedSpecialist(name: string, seed: string) {
  const template = roleOfSeed(seed, templateSeedId);
  return template ? roles[template].name === name : roleOfSeed(seed, generatedSeedId) !== undefined;
}
