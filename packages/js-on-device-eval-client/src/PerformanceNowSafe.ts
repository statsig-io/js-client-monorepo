/**
 * `performance.now()` where it exists, otherwise `Date.now()`.
 * Some edge runtimes, such as Akamai EdgeWorkers, do not provide `performance`.
 */
export const _performanceNowSafe = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
