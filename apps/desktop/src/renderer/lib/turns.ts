/**
 * Runs one thing at a time, however often it is asked for. Asked again in the meantime, it runs once more afterwards,
 * so what comes last is never out of date. It rests for as long as it took: in a very large project, looking at the
 * files after every step would otherwise never stop.
 */
export function oneAtATime<T>(run: (given: T) => Promise<unknown>): (given: T) => Promise<void> {
  let busy = false;
  let next: { given: T } | undefined;
  return async (given) => {
    next = { given };
    if (busy) return;
    busy = true;
    while (next) {
      const now: { given: T } = next;
      next = undefined;
      const began = performance.now();
      await run(now.given).catch(() => {});
      if (next) await new Promise((resolve) => setTimeout(resolve, performance.now() - began));
    }
    busy = false;
  };
}
