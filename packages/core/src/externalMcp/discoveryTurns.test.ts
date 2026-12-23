import { expect, it } from "vitest";
import { createDiscoveryTurns } from "./discoveryTurns";

const tick = () => new Promise((resolve) => setImmediate(resolve));

it("runs the discoveries of one user one after the other", async () => {
  const inTurn = createDiscoveryTurns();
  const events: string[] = [];
  const finish: Array<() => void> = [];
  const work =
    (name: string, fails = false) =>
    async () => {
      events.push(`start ${name}`);
      await new Promise<void>((resolve) => finish.push(resolve));
      events.push(`end ${name}`);
      if (fails) throw new Error(name);
      return name;
    };
  const first = inTurn("ada", work("first", true));
  const second = inTurn("ada", work("second"));
  const other = inTurn("bob", work("other"));
  await tick();
  expect(events).toEqual(["start first", "start other"]);
  finish[0]!();
  await expect(first).rejects.toThrow("first");
  await tick();
  expect(events).toEqual([
    "start first",
    "start other",
    "end first",
    "start second",
  ]);
  finish[1]!();
  finish[2]!();
  expect(await Promise.all([second, other])).toEqual(["second", "other"]);
});

it("refuses a user who discovers too often and leaves others alone", async () => {
  const inTurn = createDiscoveryTurns(2);
  const work = async () => "done";
  await inTurn("ada", work);
  await inTurn("ada", work);
  await expect(inTurn("ada", work)).rejects.toMatchObject({
    code: "TOO_MANY_REQUESTS",
    details: { retryAfterSeconds: expect.any(Number) as number },
  });
  expect(await inTurn("bob", work)).toBe("done");
});
