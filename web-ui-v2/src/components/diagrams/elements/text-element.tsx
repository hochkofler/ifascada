import { useTranslation } from "react-i18next";
import type { ElementProps } from "./types";

export function TextElement({ element }: ElementProps) {
  const { w, h, label } = element;
  const size = Math.min(h * 0.75, w / Math.max(1, label.length * 0.56));
  return (
    <>
      <rect width={w} height={h} fill="transparent" />
      <text x={0} y={h / 2} dy="0.35em" fontSize={size} fontWeight={600} fill="var(--foreground)">
        {label}
      </text>
    </>
  );
}

/** Tipo que esta version de la web no conoce: se ve que hay algo y no se pierde al guardar. */
export function UnknownElement({ element }: ElementProps) {
  const { t } = useTranslation();
  return (
    <>
      <rect
        width={element.w}
        height={element.h}
        fill="none"
        stroke="var(--muted-foreground)"
        strokeDasharray="4 4"
      />
      <text x={6} y={16} fontSize={13} fill="var(--muted-foreground)">
        {t("diagrams.kinds.unknown")}
      </text>
    </>
  );
}
