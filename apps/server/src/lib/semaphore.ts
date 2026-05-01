/**
 * Bounded-concurrency primitive. The runner uses this to keep at most N requests in flight,
 * which is what the README means by "no naïve Promise.all 50 cases."
 *
 * Coupled with the Anthropic SDK's built-in 429 retry-with-jitter, this is a sufficient
 * answer to rate limits for a 50-case Haiku eval. In production we'd swap this for a
 * token-bucket keyed on tokens-per-minute. See NOTES.md.
 */
export class Semaphore {
  private waiting: Array<() => void> = [];
  private active = 0;
  constructor(private readonly max: number) {}
  async acquire(): Promise<() => void> {
    if (this.active < this.max) {
      this.active++;
      return () => this.release();
    }
    return new Promise<() => void>((resolve) => {
      this.waiting.push(() => {
        this.active++;
        resolve(() => this.release());
      });
    });
  }
  private release() {
    this.active--;
    const next = this.waiting.shift();
    if (next) next();
  }
}
