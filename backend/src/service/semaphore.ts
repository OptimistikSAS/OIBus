/**
 * Let at most `limit` tasks hold a permit at once: the others wait in the order they asked for one.
 */
export default class Semaphore {
  private readonly limit: number;
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(limit: number) {
    this.limit = limit;
  }

  /**
   * Wait for a permit, and return the function giving it back (calling it again does nothing). Throws the reason of
   * `signal` when it is aborted before the permit is given, the task then no longer waiting.
   */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.running < this.limit) {
      this.running++;
    } else {
      // The permit of the task releasing it is handed over as it is: `running` does not change
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          this.waiting.splice(this.waiting.indexOf(give), 1);
          reject(signal!.reason);
        };
        const give = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        this.waiting.push(give);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.waiting.shift();
      if (next) {
        next();
      } else {
        this.running--;
      }
    };
  }

  /** The number of tasks holding a permit */
  get active(): number {
    return this.running;
  }

  /** The number of tasks waiting for a permit */
  get pending(): number {
    return this.waiting.length;
  }
}
