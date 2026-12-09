/**
 * Let at most `limit` tasks hold a permit at once: the others wait in the order they asked for one. The limit can change
 * while tasks hold permits (see `limit`).
 */
export default class Semaphore {
  private _limit: number;
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(limit: number) {
    this._limit = limit;
  }

  get limit(): number {
    return this._limit;
  }

  /**
   * A higher limit gives permits to the tasks waiting at once, a lower one lets the tasks holding a permit finish: the
   * permits they give back are not given again until fewer than `limit` tasks hold one.
   */
  set limit(limit: number) {
    this._limit = limit;
    while (this.running < this._limit && this.waiting.length > 0) {
      this.running++;
      this.waiting.shift()!();
    }
  }

  /**
   * Wait for a permit, and return the function giving it back (calling it again does nothing). Throws the reason of
   * `signal` when it is aborted before the permit is given, the task then no longer waiting.
   */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.running < this._limit) {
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
      // Given to the next task waiting as it is, unless a lower limit takes it back
      if (this.running <= this._limit && this.waiting.length > 0) {
        this.waiting.shift()!();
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
