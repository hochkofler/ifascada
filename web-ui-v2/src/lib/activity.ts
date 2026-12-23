import type { TFunction } from "i18next";

/**
 * Cuanto tiempo sin reportar hace que algo deje de contar como parte de la planta.
 *
 * El catalogo arrastra edges, dispositivos y sitios de pruebas viejas (en la auditoria del
 * 30-10-2026: 57 edges de los que 2 eran reales). Mostrados junto a lo real, pintaban de rojo
 * casi toda la grilla y dejaban el badge de edges en linea siempre en ambar.
 *
 * Una semana y no menos: los edges corren BAJO SOLICITUD (una balanza puede no usarse en todo
 * un fin de semana largo), asi que unos dias callado es operacion normal, no un retiro.
 */
export const RETIRED_AFTER_DAYS = 7;

function ageSecs(iso: string | null | undefined, nowMs: number): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.floor((nowMs - t) / 1000));
}

/** Sin reportar hace mas de {@link RETIRED_AFTER_DAYS} dias, o nunca. */
export function isRetired(
  lastSeenIso: string | null | undefined,
  nowMs: number = Date.now()
): boolean {
  return ageSecs(lastSeenIso, nowMs) > RETIRED_AFTER_DAYS * 86_400;
}

/**
 * Edad relativa corta ("hace 14 min") para mostrar junto a la hora absoluta.
 *
 * La hora sola obliga al operador a hacer la resta contra el reloj para saber si un valor esta
 * vigente; la edad lo dice de un vistazo, que es lo que hace falta para no confundir un valor
 * congelado con uno vivo.
 */
export function formatAge(
  t: TFunction,
  iso: string | null | undefined,
  nowMs: number = Date.now()
): string {
  const secs = ageSecs(iso, nowMs);
  if (!Number.isFinite(secs)) return "";
  if (secs < 60) return t("age.now");
  if (secs < 3600) return t("age.minutes", { count: Math.floor(secs / 60) });
  if (secs < 86_400) return t("age.hours", { count: Math.floor(secs / 3600) });
  return t("age.days", { count: Math.floor(secs / 86_400) });
}
