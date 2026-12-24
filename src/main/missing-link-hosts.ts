import { Effect } from "effect";
import { type CentralAuthOperationError, hasAuthCode } from "./central-auth-effects";

const WAIT_START_MS = 2_000;
const WAIT_LIMIT_MS = 2 * 60_000;

interface MissingLinkHost {
  readonly failure: CentralAuthOperationError;
  readonly waitMs: number;
  readonly retryAt: number;
}

export class MissingLinkHosts {
  readonly #missing = new Map<string, MissingLinkHost>();

  check<A>(
    hostId: string,
    ask: Effect.Effect<A, CentralAuthOperationError>,
  ): Effect.Effect<A, CentralAuthOperationError> {
    return Effect.suspend(() => {
      const known = this.#missing.get(hostId);
      if (known && Date.now() < known.retryAt) return Effect.fail(known.failure);
      return ask.pipe(
        Effect.tap(() => Effect.sync(() => this.forget(hostId))),
        Effect.tapError((failure) => Effect.sync(() => this.#failed(hostId, failure))),
      );
    });
  }

  forget(hostId: string): void {
    this.#missing.delete(hostId);
  }

  forgetAll(): void {
    this.#missing.clear();
  }

  #failed(hostId: string, failure: CentralAuthOperationError): void {
    if (!hasAuthCode(failure, "host_not_found")) return;
    const known = this.#missing.get(hostId);
    if (known && Date.now() < known.retryAt) return;
    const waitMs = known ? Math.min(WAIT_LIMIT_MS, known.waitMs * 2) : WAIT_START_MS;
    this.#missing.set(hostId, {
      failure,
      waitMs,
      retryAt: Date.now() + waitMs * (0.5 + Math.random() / 2),
    });
  }
}
