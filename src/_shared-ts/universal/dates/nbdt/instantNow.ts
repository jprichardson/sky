/** Real UTC wall-clock timestamp, including seconds and milliseconds (not notebook time). */
export function instantNow(): string {
  return Temporal.Now.instant().toString({ smallestUnit: 'millisecond' })
}

/** Millisecond timestamps for timers shared between the service and browsers, including those without Temporal. */
export function epochMillisecondsNow(): number {
  return typeof Temporal === 'undefined'
    ? Math.floor(performance.timeOrigin + performance.now())
    : Temporal.Now.instant().epochMilliseconds
}
