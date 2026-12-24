import { Effect } from "effect";
import { type EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";
import { proxyDispatcher } from "./provider-api-key-checks";

interface UsageRequest {
  readonly method?: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly redirect?: "error";
  readonly signal: AbortSignal;
}

interface UsageResponse {
  readonly status: number;
  readonly ok: boolean;
  json(): Promise<unknown>;
}

export type UsageFetch = (request: UsageRequest) => Promise<UsageResponse>;

export function withUsageFetch<A, E, R>(
  url: string,
  use: (fetch: UsageFetch) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.suspend(() => {
    let dispatcher: EnvHttpProxyAgent | null = null;
    const usageFetch: UsageFetch = async (request) => {
      dispatcher = proxyDispatcher(url, {});
      return dispatcher ? proxiedFetch(url, { ...request, dispatcher }) : fetch(url, request);
    };
    return use(usageFetch).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          const opened = dispatcher;
          return opened ? Effect.tryPromise(() => opened.destroy()).pipe(Effect.ignore) : Effect.void;
        }),
      ),
    );
  });
}
