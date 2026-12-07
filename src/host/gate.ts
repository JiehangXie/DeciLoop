/**
 * What the decision requests of every agent share: how many run at once, and
 * a pause after the service's final rate-limit refusal.
 *
 * Intent decisions always run; a failed one leaves the full tool list in
 * place. A step-boundary decision is optional, so it steps aside for a while
 * after the service refused one for rate limiting, which keeps a long turn
 * with subagents from hammering a service that just said no.
 * @module deciloop/host/gate
 */

/** Caps concurrent decision requests and suspends optional ones after a rate-limit refusal. */
export class DecisionGate {
  #throttledUntil = 0
  #inFlight = 0
  readonly #waiting: (() => void)[] = []
  readonly #cap: () => number

  /**
   * @param maxConcurrent - decision requests in flight at most, across every
   * agent; a getter lets a live configuration change follow without a restart.
   */
  constructor(maxConcurrent: number | (() => number) = 4) {
    this.#cap = typeof maxConcurrent === 'function' ? maxConcurrent : () => maxConcurrent
  }

  /** The cap currently in force, read fresh so a live setting applies at once. */
  get maxConcurrent(): number {
    const value = this.#cap()
    return Number.isFinite(value) ? Math.max(1, Math.trunc(value)) : 4
  }

  /** Whether an optional decision may run. */
  get spare(): boolean {
    return Date.now() >= this.#throttledUntil
  }

  /** Suspend optional decisions after a final rate-limit response. */
  throttle(retryAfterMs = 60_000): void {
    this.#throttledUntil = Math.max(this.#throttledUntil, Date.now() + retryAfterMs)
  }

  /**
   * Run one decision request, waiting while the cap is reached.
   * @param task - the request to run.
   * @param signal - cancel a waiter without consuming a request slot.
   * @returns what the request returned.
   */
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    if (this.#inFlight >= this.maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        const resume = (): void => {
          signal?.removeEventListener('abort', abort)
          resolve()
        }
        const abort = (): void => {
          const index = this.#waiting.indexOf(resume)
          if (index < 0) return
          this.#waiting.splice(index, 1)
          reject(signal?.reason)
        }
        this.#waiting.push(resume)
        signal?.addEventListener('abort', abort, { once: true })
      })
    }
    else this.#inFlight += 1
    try {
      signal?.throwIfAborted()
      return await task()
    } finally {
      const next = this.#waiting.shift()
      if (next === undefined) this.#inFlight -= 1
      else next()
    }
  }
}
