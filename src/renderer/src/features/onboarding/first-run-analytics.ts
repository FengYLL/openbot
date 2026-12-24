import type { DesktopAnalyticsProperties } from "../../analytics";
import type { FirstRunAnswers } from "./first-run-profile";

type AnswersEvent = DesktopAnalyticsProperties<"onboarding_answers">;

function weeklyChoice(
  weekly: FirstRunAnswers["weekly"],
  asked: boolean,
): Pick<AnswersEvent, "weekly" | "weekly_focus"> {
  if (!asked) return { weekly: "not_asked" };
  if (!weekly) return { weekly: "skipped" };
  return weekly.focus ? { weekly: "offered", weekly_focus: weekly.focus } : { weekly: "typed" };
}

export function firstRunAnswersEvent(
  answers: FirstRunAnswers,
  setup: { weeklyAsked: boolean; agentCount: number; resumed: boolean },
): AnswersEvent {
  return {
    goals: answers.goals,
    goal_count: answers.goals.length,
    goal_typed: answers.task !== "",
    ...weeklyChoice(answers.weekly, setup.weeklyAsked),
    agent_count: setup.agentCount,
    resumed: setup.resumed,
  };
}
