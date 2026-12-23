import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { anySignal } from "./abortSignals";

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const fired = (signal: AbortSignal) =>
  new Promise((resolve) =>
    signal.addEventListener("abort", resolve, { once: true }),
  );

it("fires with the reason of the signal that fires first", async () => {
  const controller = new AbortController();
  const signal = anySignal([AbortSignal.timeout(60_000), controller.signal]);
  expect(signal.aborted).toBe(false);
  controller.abort("stopped");
  expect(signal.reason).toBe("stopped");

  const timed = anySignal([
    AbortSignal.timeout(5),
    new AbortController().signal,
  ]);
  await fired(timed);
  expect(timed.reason).toMatchObject({ name: "TimeoutError" });

  expect(anySignal([signal, timed]).reason).toBe("stopped");
});

it("still fires when only its listener refers to it", async () => {
  const listening = () => fired(anySignal([AbortSignal.timeout(40)]));
  const waiting = listening();
  await pause();
  collectGarbage();
  await expect(waiting).resolves.toBeDefined();
});

it("still ends at its time limit when nothing listens to it", async () => {
  const signal = anySignal([AbortSignal.timeout(40)]);
  await pause();
  collectGarbage();
  await vi.waitFor(() => expect(signal.aborted).toBe(true));
});

it.each(["no listener", "a listener"])(
  "leaves nothing in memory after it fired with %s",
  async (kind) => {
    const use = () => {
      const controller = new AbortController();
      const request = { body: "large" };
      const signal = anySignal([
        AbortSignal.timeout(60_000),
        controller.signal,
      ]);
      if (kind === "a listener") void fired(signal);
      controller.abort(Object.assign(new Error("closed"), { request }));
      return [new WeakRef<object>(signal), new WeakRef<object>(request)];
    };
    const held = use();
    await pause();
    collectGarbage();
    expect(held.map((reference) => reference.deref())).toEqual([
      undefined,
      undefined,
    ]);
  },
);
