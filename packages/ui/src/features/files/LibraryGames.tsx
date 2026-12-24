import { Button, Play } from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import { useText } from "@openbot/ui/text";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { AgentAvatar } from "../agents/AgentAvatar";

const GAMES_SHOWN = 8;

export function LibraryGames(props: { games: readonly AgentProfile[]; onPlay: (agentId: string) => void }) {
  const { t } = useText();
  const headingId = `library-games-${createUniqueId()}`;
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? props.games : props.games.slice(0, GAMES_SHOWN));
  const toggleLabel = () =>
    all() ? t("conversation.tasks.showLess") : t("conversation.tasks.showAll", { count: props.games.length });
  return (
    <Show when={props.games.length > 0}>
      <section class="library-games" aria-labelledby={headingId}>
        <div class="library-games-head">
          <h3 id={headingId} class="library-games-title">
            {t("files.games")}
          </h3>
          <Show when={props.games.length > GAMES_SHOWN}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={all() ? "true" : "false"}
              onClick={() => setAll((shownAll) => !shownAll)}
            >
              {toggleLabel()}
            </Button>
          </Show>
        </div>
        <ul class="library-games-list">
          <For each={shown()} keyed={(game) => game.id}>
            {(game) => (
              <li>
                <Button type="button" variant="ghost" class="library-game" onClick={() => props.onPlay(game().id)}>
                  <AgentAvatar agent={game()} class="library-game-avatar" />
                  <span class="library-truncate library-game-name" dir="auto">
                    {game().name}
                  </span>
                  <span class="library-game-play">
                    <Play aria-hidden="true" />
                    {t("app.gameStudio.play")}
                  </span>
                </Button>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}
