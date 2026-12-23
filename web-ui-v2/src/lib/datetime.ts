/**
 * Every date/time shown in this app must read the same wall-clock time regardless of which
 * operator's machine (and its own OS locale/timezone settings) is looking at the screen --
 * `new Date(x).toLocaleString()` (what the app being replaced does everywhere) depends on the
 * browser's own timezone, which is the actual bug, not just a formatting nicety. Pin to the
 * real deployment's timezone instead. A future multi-site deployment in a different timezone
 * is then a one-line change here, not a search-and-replace across every page.
 */
export const SERVER_TIME_ZONE = "America/La_Paz";

export function formatServerDateTime(iso: string): string {
  return new Intl.DateTimeFormat("es-BO", {
    timeZone: SERVER_TIME_ZONE,
    dateStyle: "short",
    timeStyle: "medium",
    hour12: false,
  }).format(new Date(iso));
}

/**
 * Desfase de `SERVER_TIME_ZONE` respecto de UTC en el instante `ms` (La Paz: -4 h). Sirve para
 * alinear marcas de un eje a la hora de pared de la planta, no a la de la PC que mira.
 */
export function serverUtcOffsetMs(ms: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: SERVER_TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value])
  );
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute)
  );
  return wall - Math.floor(ms / 60_000) * 60_000;
}

/** Etiqueta corta para un eje de tiempo: solo la hora si el rango cabe en un dia. */
export function formatServerTick(ms: number, spanMs: number): string {
  return new Intl.DateTimeFormat("es-BO", {
    timeZone: SERVER_TIME_ZONE,
    hour12: false,
    ...(spanMs > 86_400_000
      ? { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }
      : { hour: "2-digit", minute: "2-digit" }),
  }).format(new Date(ms));
}

export function formatServerTime(iso: string): string {
  return new Intl.DateTimeFormat("es-BO", {
    timeZone: SERVER_TIME_ZONE,
    timeStyle: "medium",
    hour12: false,
  }).format(new Date(iso));
}
