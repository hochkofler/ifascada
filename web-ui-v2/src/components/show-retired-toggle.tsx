import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Switch } from "@/components/ui/switch";
import { RETIRED_AFTER_DAYS } from "@/lib/activity";

/**
 * Interruptor para ver lo que se oculta por inactivo (sin reportar hace mas de una semana).
 * Oculto por defecto para que los restos de pruebas no tapen la planta, pero sin borrar nada: a
 * un clic, por si alguien busca justamente un equipo que hace mucho no reporta. Si no hay nada
 * oculto, no se muestra.
 */
export function ShowRetiredToggle({
  hiddenCount,
  checked,
  onCheckedChange,
}: {
  hiddenCount: number;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  if (hiddenCount === 0 && !checked) return null;
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-xs text-muted-foreground">
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
      {t("common.showRetired", { count: hiddenCount, days: RETIRED_AFTER_DAYS })}
    </label>
  );
}
