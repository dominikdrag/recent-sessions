// The desktop app gives a surface module two seconds to answer a drawing,
// and past that unmounts it and leaves a line of error in its place. An app
// busy opening a long session is enough to miss that, so a failure is not
// the end: the module rests for a while and is then mounted anew, sooner the
// first time and later while it keeps failing.

/** How long the module rests after each failure in a row; the last holds. */
export const RETRY_MS = [3_000, 10_000, 30_000, 60_000, 300_000] as const
/** A failure this long after the last one starts the waits over. */
export const FAULT_QUIET_MS = 600_000

export type Restarter = {
  /**
   * The `Client` key of the mount now drawn. The first is the plain name;
   * each mount after a failure takes a new one, so the surface starts a new
   * instance and holds nothing of the failed one against it.
   */
  key: () => string
  /** True from a failure until `wake`: the module is left out of the drawing. */
  isResting: () => boolean
  /** Whether `element` is a key of this module's, of any mount. */
  owns: (element: string) => boolean
  /**
   * Hears that the mount under `element` failed at `now`. Answers how long
   * to rest, in milliseconds, or undefined when it is not news: a late word
   * about a mount already given up, or one more while resting.
   */
  fault: (element: string, now: number) => number | undefined
  /** Ends the rest: the next drawing mounts the module under a new key. */
  wake: () => void
}

export const restarter = (name: string): Restarter => {
  let mount = 0
  let isResting = false
  let faults = 0
  let lastFaultAt = 0
  const key = (): string => (mount === 0 ? name : `${name}:${mount}`)

  return {
    key,
    isResting: () => isResting,
    owns: element => element === name || element.startsWith(`${name}:`),
    fault: (element, now) => {
      if (isResting || element !== key()) return undefined
      faults = now - lastFaultAt > FAULT_QUIET_MS ? 1 : faults + 1
      lastFaultAt = now
      isResting = true

      return RETRY_MS[Math.min(faults, RETRY_MS.length) - 1]
    },
    wake: () => {
      if (!isResting) return
      isResting = false
      mount += 1
    },
  }
}
