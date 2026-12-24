import { isCustomProviderHarness } from "@openbot/contracts/ipc";
import { Effect, Schema } from "effect";
import type { AgentClient } from "../agent-client";

const PROFILE_CLIENT_LIMIT = 3;
export const PROFILE_CLIENT_SLOT_POLL_MS = 250;

export class ProfileClientSlotUnavailable extends Schema.TaggedError<ProfileClientSlotUnavailable>()(
  "ProfileClientSlotUnavailable",
  {},
) {}

export function waitForSlot<A>(
  claim: () => A | null,
  waitMs: number,
  pollMs: number = PROFILE_CLIENT_SLOT_POLL_MS,
  aborted?: () => boolean,
): Effect.Effect<A, ProfileClientSlotUnavailable> {
  return Effect.suspend(() => {
    const deadline = Date.now() + waitMs;
    const attempt = (): Effect.Effect<A, ProfileClientSlotUnavailable> =>
      Effect.suspend(() => {
        if (aborted?.()) return Effect.fail(new ProfileClientSlotUnavailable());
        const claimed = claim();
        if (claimed !== null) return Effect.succeed(claimed);
        if (Date.now() >= deadline) return Effect.fail(new ProfileClientSlotUnavailable());
        return Effect.sleep(pollMs).pipe(Effect.andThen(attempt));
      });
    return attempt();
  });
}

export class ProfileClients {
  readonly #clients = new Map<AgentClient, { cancelled: boolean }>();

  busy(): boolean {
    return this.#clients.size >= PROFILE_CLIENT_LIMIT;
  }

  hasSpare(): boolean {
    return this.#clients.size < PROFILE_CLIENT_LIMIT - 1;
  }

  usesProvider(provider: AgentClient["provider"]): boolean {
    return [...this.#clients.keys()].some((client) => client.provider === provider);
  }

  run<A, E, R>(
    client: AgentClient,
    generate: (cancelled: () => boolean) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> {
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const generation = { cancelled: false };
        this.#clients.set(client, generation);
        return generation;
      }),
      (generation) => generate(() => generation.cancelled),
      () =>
        Effect.sync(() => {
          this.#clients.delete(client);
        }),
    );
  }

  runWhenFree<A, E, R>(
    createClient: () => AgentClient,
    generate: (client: AgentClient, cancelled: () => boolean) => Effect.Effect<A, E, R>,
    waitMs: number,
    pollMs: number = PROFILE_CLIENT_SLOT_POLL_MS,
    aborted?: () => boolean,
  ): Effect.Effect<A, E | ProfileClientSlotUnavailable, R> {
    const claim = () => {
      if (this.busy()) return null;
      const client = createClient();
      const generation = { cancelled: false };
      this.#clients.set(client, generation);
      return { client, generation };
    };
    return Effect.acquireUseRelease(
      waitForSlot(claim, waitMs, pollMs, aborted),
      ({ client, generation }) => generate(client, () => generation.cancelled),
      ({ client }) =>
        Effect.sync(() => {
          this.#clients.delete(client);
        }),
    );
  }

  readonly stopEndpointClients = Effect.fn("ProfileClients.stopEndpointClients")(function* (this: ProfileClients) {
    for (const [client, generation] of this.#clients) {
      if (!isCustomProviderHarness(client.provider)) continue;
      generation.cancelled = true;
      yield* client.stop().pipe(Effect.ignore);
    }
  }).bind(this);

  release(): AgentClient[] {
    const clients = [...this.#clients.keys()];
    this.#clients.clear();
    return clients;
  }
}
