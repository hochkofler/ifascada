/** Formato de `crates/central-server/src/naming.rs`: SITIO.AREA.UNIDAD.EQUIPO.SEÑAL.ATRIBUTO. */
export const CANONICAL_RE =
  /^[A-Z0-9_]{2,12}\.[A-Z0-9_]{2,12}\.[A-Z0-9_]{2,12}\.[A-Z0-9_]{2,16}\.[A-Z0-9_]{2,8}\.[A-Z0-9_]{2,8}$/;

/** Minúsculas ASCII separadas por `_`, sin acentos ni signos. */
function slug(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Recorta por el medio: el número final es lo que distingue a equipos y señales parecidos. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const digits = /\d*$/.exec(text)![0].slice(-(max - 1));
  return text.slice(0, max - digits.length).replace(/_+$/, "") + digits;
}

/** El central admite códigos de hasta 100 caracteres. */
export function proposeTagCode(device: string, tag: string): string {
  return shorten(["tag", slug(device), slug(tag)].filter(Boolean).join("_"), 100);
}

function segment(text: string | undefined, max: number): string {
  const full = slug(text ?? "").toUpperCase();
  if (full.length < 2) return full === "" ? "GEN" : `${full}_`;
  return shorten(full, max);
}

export function proposeCanonical(ctx: {
  site: string;
  area?: string;
  line?: string;
  device: string;
  signal: string;
}): string {
  return [
    segment(ctx.site, 12),
    segment(ctx.area, 12),
    segment(ctx.line, 12),
    segment(ctx.device, 16),
    segment(ctx.signal, 8),
    "PV",
  ].join(".");
}
