import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** `metadata_json` completo. Al guardar reemplaza todo, incluidas las claves sin formulario. */
export function AdvancedJson({
  value,
  onChange,
  invalid,
  readOnly,
}: {
  value: string;
  onChange: (text: string) => void;
  invalid: boolean;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{t("config.form.json.label")}</Label>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={readOnly}
        aria-invalid={invalid}
        aria-describedby={`${id}-help`}
        spellCheck={false}
        className="min-h-72 font-mono text-xs md:text-xs"
      />
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        {t("config.form.json.help")}
      </p>
      {invalid && (
        <p role="alert" className="text-sm text-destructive">
          {t("config.form.json.invalid")}
        </p>
      )}
    </div>
  );
}
