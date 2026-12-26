import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { currentOrigin, runWithOrigin, type OriginContext } from "./origin-context.ts";

const A: OriginContext = { surfaceId: "face-a", sessionId: "session-a" };
const B: OriginContext = { surfaceId: "face-b", sessionId: undefined };

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

describe("the origin of a piece of work", () => {
  it("is nothing outside a command", () => {
    expect(currentOrigin()).toBeUndefined();
  });

  it("is the origin the work was run with", () => {
    expect(runWithOrigin(A, () => currentOrigin())).toBe(A);
  });

  it("is gone again once the work has returned", () => {
    runWithOrigin(A, () => undefined);

    expect(currentOrigin()).toBeUndefined();
  });

  it("follows the work across an await", async () => {
    const seen = await runWithOrigin(A, async () => {
      await tick();
      await Promise.resolve();
      return currentOrigin();
    });

    expect(seen).toBe(A);
  });

  it("follows the work into a timer it started", async () => {
    const seen = await runWithOrigin(
      A,
      () =>
        new Promise<OriginContext | undefined>((resolve) => {
          setTimeout(() => resolve(currentOrigin()), 5);
        }),
    );

    expect(seen).toBe(A);
  });

  it("follows the work into a promise callback and an unawaited task", async () => {
    let fromThen: OriginContext | undefined;
    let fromDetached: OriginContext | undefined;
    let detached: Promise<void> = Promise.resolve();
    await runWithOrigin(A, async () => {
      await Promise.resolve().then(() => {
        fromThen = currentOrigin();
      });
      detached = (async () => {
        await tick();
        fromDetached = currentOrigin();
      })();
    });
    await detached;

    expect(fromThen).toBe(A);
    expect(fromDetached).toBe(A);
  });

  it("gives a listener the origin of whoever emits, not of whoever registered it", async () => {
    const emitter = new EventEmitter();
    const seen: (OriginContext | undefined)[] = [];
    runWithOrigin(A, () => emitter.on("event", () => seen.push(currentOrigin())));

    runWithOrigin(B, () => emitter.emit("event"));
    emitter.emit("event");
    await tick();

    expect(seen).toEqual([B, undefined]);
  });

  it("keeps two pieces of work that run at the same time apart", async () => {
    const seen: string[] = [];
    const work = (origin: OriginContext, delay: number) =>
      runWithOrigin(origin, async () => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        seen.push(`${origin.surfaceId}:${currentOrigin()?.surfaceId}`);
      });

    await Promise.all([work(A, 15), work(B, 5)]);

    expect(seen).toEqual(["face-b:face-b", "face-a:face-a"]);
  });

  it("is the inner origin inside work that runs another command, and the outer one after it", async () => {
    const seen: (string | undefined)[] = [];
    await runWithOrigin(A, async () => {
      await runWithOrigin(B, async () => {
        await tick();
        seen.push(currentOrigin()?.surfaceId);
      });
      seen.push(currentOrigin()?.surfaceId);
    });

    expect(seen).toEqual(["face-b", "face-a"]);
  });
});
