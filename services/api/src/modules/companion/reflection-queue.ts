/**
 * Post-turn reflections of one session run one at a time, in the order of their turns (dogfood RC).
 *
 * The answer never waits for a reflection (ADR-005): a follow-up sent while the previous reflection
 * is still running is answered at once. Only its own reflection waits, and then starts from what
 * the previous one left in the database. So an exchange is never reflected twice, a hypothesis is
 * never created twice by two reflections racing, and the thread ends as the last turn left it,
 * whatever order the models happen to answer in.
 *
 * A turn takes its place in the queue when its answer is done (before `answer.done` is sent), so
 * the order is the order in which the user saw the answers. The app runs one API process for one
 * user: an in-process queue is enough.
 */
export class SessionReflections {
  private readonly tails = new Map<string, Promise<void>>()

  /** @param delayMs development only: holds every reflection back, to exercise follow-ups sent while one runs. */
  constructor(private readonly delayMs = 0) {}

  /** Whether a reflection of this session is queued or running. */
  pending(sessionId: string): boolean {
    return this.tails.has(sessionId)
  }

  /**
   * Takes the next place in the session's queue. `run` waits for every earlier reflection of the
   * session to settle (done or failed), then runs; `release` gives the place up without running.
   */
  enqueue(sessionId: string): { run: <T>(work: () => Promise<T>) => Promise<T>; release: () => void } {
    const previous = this.tails.get(sessionId) ?? Promise.resolve()
    let settle = () => {}
    const done = new Promise<void>((resolve) => {
      settle = resolve
    })
    this.tails.set(sessionId, done)
    let released = false
    const release = () => {
      if (released) return
      released = true
      settle()
      if (this.tails.get(sessionId) === done) this.tails.delete(sessionId)
    }
    return {
      run: async <T>(work: () => Promise<T>): Promise<T> => {
        try {
          await previous
          if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs))
          return await work()
        } finally {
          release()
        }
      },
      release,
    }
  }
}
