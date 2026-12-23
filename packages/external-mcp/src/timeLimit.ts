import vm from "node:vm";

const context = vm.createContext({ work: undefined });
const call = new vm.Script("work()");

/** Runs synchronous work and throws once it takes too long. A timer could not interrupt it. */
export function withinTime<T>(limitMs: number, work: () => T): T {
  const outer: unknown = context.work;
  context.work = work;
  try {
    return call.runInContext(context, { timeout: limitMs }) as T;
  } finally {
    context.work = outer;
  }
}
