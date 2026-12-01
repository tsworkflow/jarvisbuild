/**
 * Felles hjelper for ALLE porter i pakken (GrantVerifier, EpochSource, EntityStateSource, ReplayGuard, AggregateCacheStore, EntityAccessSource): en port kan være synkron eller
 * asynkron, og både et synkront kast og et avvist løfte er `ok: false` - aldri et unntak som bryter ut av verifikasjonen, og aldri en stille «ok».
 */
export type PortResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

export async function callPort<T>(call: () => T | Promise<T>): Promise<PortResult<T>> {
  try {
    return { ok: true, value: await call() };
  } catch {
    return { ok: false };
  }
}
