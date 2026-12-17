/** True when the person asked their device for less movement. The moon then simply is where it would have ended up. */
export function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
