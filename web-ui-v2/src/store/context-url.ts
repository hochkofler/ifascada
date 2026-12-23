/**
 * El contexto operativo (sitio / linea / area / celda / edge) vive en la URL ademas del store.
 *
 * Antes vivia solo en memoria: una vista filtrada no se podia compartir con un link ni
 * sobrevivia a una recarga. La URL es la fuente al arrancar (ver context-store.ts) y el store la
 * mantiene al dia despues (ver use-context-url-sync.ts).
 */
export const CONTEXT_KEYS = ["site", "line", "area", "cell", "edge"] as const;
export type ContextKey = (typeof CONTEXT_KEYS)[number];
export type OperationalContext = Record<ContextKey, string>;

/** En /config, `?edge=` es el edge que se está configurando, no un filtro de contexto. */
function contextKeys(pathname: string): readonly ContextKey[] {
  return pathname === "/config" ? CONTEXT_KEYS.filter((key) => key !== "edge") : CONTEXT_KEYS;
}

export function inSync(
  search: Record<string, unknown>,
  ctx: OperationalContext,
  pathname: string
): boolean {
  return contextKeys(pathname).every((key) => String(search[key] ?? "") === ctx[key]);
}

export function contextFromSearch(search: string, pathname = ""): Partial<OperationalContext> {
  const params = new URLSearchParams(search);
  const out: Partial<OperationalContext> = {};
  for (const key of contextKeys(pathname)) {
    const value = params.get(key);
    if (value) out[key] = value;
  }
  return out;
}

/**
 * Mezcla el contexto en los search params actuales: los niveles con valor se escriben, los
 * vacios se quitan, y los parametros propios de cada pagina se conservan.
 */
export function mergeContextIntoSearch(
  prev: Record<string, unknown>,
  ctx: OperationalContext,
  pathname = ""
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...prev };
  for (const key of contextKeys(pathname)) {
    if (ctx[key]) next[key] = ctx[key];
    else delete next[key];
  }
  return next;
}
