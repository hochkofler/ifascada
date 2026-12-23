import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** Piezas comunes a las dos acciones que reinician un edge: aplicar y volver atrás. */

export function RestartWarning({ online }: { online: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-1 text-sm">
      <p className="font-medium text-warning">{t("config.publish.restart")}</p>
      {!online && <p className="text-muted-foreground">{t("config.publish.edgeOff")}</p>}
    </div>
  );
}

/** Mientras el central responde no se puede cerrar: cancelar no detendría el reinicio. */
export function InProgress({ text }: { text: string }) {
  return (
    <p role="status" className="text-sm font-medium">
      {text}
    </p>
  );
}

/** Casilla que hay que marcar antes de poder reiniciar el edge. */
export function ConfirmBox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-sm">
      <Checkbox id={id} checked={checked} onCheckedChange={(value) => onChange(value === true)} />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

export function CommentField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{t("config.publish.comment")}</Label>
      <Textarea id={id} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

/**
 * Botón que reinicia el edge. El segundo clic de un doble clic no cuenta: el primero pudo ser el
 * que abrió este diálogo.
 */
export function RestartButton({
  disabled,
  onConfirm,
  label,
}: {
  disabled: boolean;
  onConfirm: () => void;
  label: string;
}) {
  return (
    <Button
      type="button"
      disabled={disabled}
      onClick={(event) => {
        if (event.detail <= 1) onConfirm();
      }}
    >
      {label}
    </Button>
  );
}
