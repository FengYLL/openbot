import { Skeleton } from "@openbot/ui";
import { avatarHeadColor } from "@openbot/ui/bloub-avatar";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { useText } from "@openbot/ui/text";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { createSignal, For, onSettled } from "solid-js";
import { specialistFaces } from "./first-run-specialists";

const CASTING_MS = 800;
const SLOT_COUNT = 3;

function recast<Face>(line: readonly Face[], slot: number): Face[] {
  const next = [...line];
  const waiting = next.splice(SLOT_COUNT, 1);
  const leaving = next.splice(slot, 1, ...waiting);
  return [...next, ...leaving];
}

export function FirstRunTeamLoading() {
  const { t } = useText();
  const [line, setLine] = createSignal(specialistFaces);

  onSettled(() => {
    if (prefersReducedMotion()) return;
    let turn = 0;
    const timer = window.setInterval(() => {
      const slot = turn % SLOT_COUNT;
      turn += 1;
      setLine((current) => recast(current, slot));
    }, CASTING_MS);
    return () => window.clearInterval(timer);
  });

  return (
    <div class="setup-team-loading">
      <p class="setup-team-loading-title" role="status">
        {t("onboarding.history.preparing")}
      </p>
      <div class="setup-team-loading-cards" aria-hidden="true">
        <For each={line().slice(0, SLOT_COUNT)} keyed={false}>
          {(face) => (
            <div class="setup-team-loading-card">
              <span
                class="setup-suggestion-glow"
                style={{ color: avatarHeadColor(face().avatarSeed, face().avatarHue) }}
              />
              <AgentAvatar
                class="setup-suggestion-avatar"
                seed={face().avatarSeed}
                hue={face().avatarHue}
                mood="working"
                workingFaces
              />
              <div class="setup-team-loading-text">
                <Skeleton />
                <Skeleton />
              </div>
            </div>
          )}
        </For>
      </div>
      <Skeleton class="setup-team-loading-action" />
    </div>
  );
}
