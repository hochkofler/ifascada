import { describe, it, expect } from "vitest";
import i18n from "./i18n";
import { formatAge, isRetired, RETIRED_AFTER_DAYS } from "./activity";

const NOW = Date.parse("2026-10-30T15:00:00Z");
const ago = (secs: number) => new Date(NOW - secs * 1000).toISOString();
const DAY = 86_400;

describe("isRetired", () => {
  it("un edge visto hace unos dias NO esta retirado: los edges corren bajo solicitud", () => {
    expect(isRetired(ago(3 * DAY), NOW)).toBe(false);
  });
  it("un edge sin reportar hace mas de una semana se considera retirado", () => {
    expect(isRetired(ago((RETIRED_AFTER_DAYS + 1) * DAY), NOW)).toBe(true);
  });
  it("justo en el limite todavia cuenta como activo", () => {
    expect(isRetired(ago(RETIRED_AFTER_DAYS * DAY), NOW)).toBe(false);
  });
  it("algo que nunca reporto se trata como retirado", () => {
    expect(isRetired(null, NOW)).toBe(true);
    expect(isRetired("", NOW)).toBe(true);
  });
  it("una fecha ilegible tambien se trata como retirado, no como activo", () => {
    expect(isRetired("no-es-fecha", NOW)).toBe(true);
  });
});

describe("formatAge", () => {
  const t = i18n.t.bind(i18n);
  it("segundos recientes se leen como 'ahora'", () => {
    expect(formatAge(t, ago(5), NOW)).toBe("ahora");
  });
  it("minutos", () => {
    expect(formatAge(t, ago(14 * 60), NOW)).toBe("hace 14 min");
  });
  it("horas", () => {
    expect(formatAge(t, ago(3 * 3600 + 120), NOW)).toBe("hace 3 h");
  });
  it("dias", () => {
    expect(formatAge(t, ago(2 * DAY + 5), NOW)).toBe("hace 2 d");
  });
  it("sin fecha devuelve vacio", () => {
    expect(formatAge(t, "", NOW)).toBe("");
  });
});
