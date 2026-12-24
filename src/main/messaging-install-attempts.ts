import type { RelayedPlatform } from "./relayed-messaging-installs";

export interface MessagingInstallAttempt {
  readonly platform: RelayedPlatform;
  readonly serverId: string | null;
}

const placeOf = ({ platform, serverId }: MessagingInstallAttempt) => `${platform}:${serverId ?? ""}`;

export class MessagingInstallAttempts {
  readonly #undelivered = new Map<string, MessagingInstallAttempt>();
  readonly #newest = new Map<string, MessagingInstallAttempt>();

  opened(platform: RelayedPlatform, nonce: string, serverId: string | null): void {
    const attempt = { platform, serverId };
    this.#undelivered.set(nonce, attempt);
    this.#newest.set(placeOf(attempt), attempt);
  }

  firstDelivery(platform: RelayedPlatform, nonce: string): MessagingInstallAttempt | null {
    const attempt = this.#undelivered.get(nonce);
    if (attempt?.platform !== platform) return null;
    this.#undelivered.delete(nonce);
    return attempt;
  }

  isNewest(attempt: MessagingInstallAttempt): boolean {
    return this.#newest.get(placeOf(attempt)) === attempt;
  }
}
