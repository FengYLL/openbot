import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { ProfileClientSlotUnavailable, waitForSlot } from "./profile-clients";

describe("waitForSlot", () => {
  it("returns the claim when a slot is free", async () => {
    let claims = 0;
    const value = await Effect.runPromise(
      waitForSlot(
        () => {
          claims += 1;
          return "generation";
        },
        200,
        1,
      ),
    );
    expect(value).toBe("generation");
    expect(claims).toBe(1);
  });

  it("keeps trying while busy and returns the claim when a slot frees", async () => {
    let claims = 0;
    const value = await Effect.runPromise(
      waitForSlot(
        () => {
          claims += 1;
          return claims < 4 ? null : "generation";
        },
        500,
        1,
      ),
    );
    expect(value).toBe("generation");
    expect(claims).toBe(4);
  });

  it("fails with ProfileClientSlotUnavailable when no slot frees in time", async () => {
    const failure = await Effect.runPromise(Effect.flip(waitForSlot(() => null, 25, 5)));
    expect(failure).toBeInstanceOf(ProfileClientSlotUnavailable);
  });

  it("stops waiting when the caller is aborted", async () => {
    let claims = 0;
    const failure = await Effect.runPromise(
      Effect.flip(
        waitForSlot(
          () => {
            claims += 1;
            return null;
          },
          500,
          5,
          () => true,
        ),
      ),
    );
    expect(failure).toBeInstanceOf(ProfileClientSlotUnavailable);
    expect(claims).toBe(0);
  });
});
