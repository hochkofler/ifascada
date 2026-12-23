import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api-error";
import { readConfigError } from "@/lib/config-client";
import { useConfigSession } from "@/store/config-session";

const TITLES: Record<string, string> = {
  stale_revision: "config.form.failure.stale",
  duplicate_code: "config.form.failure.duplicate",
  edit_disabled: "config.unlock.disabled",
};

/** Por qué no se guardó y qué se puede hacer. Lo escrito sigue en el formulario. */
export function FailureNotice({
  failure,
  gone = false,
  busy,
  onUnlock,
  onReload,
  texts,
}: {
  failure: unknown;
  /** El registro ya no está en el central. */
  gone?: boolean;
  busy: boolean;
  onUnlock: () => void;
  /** Sin recarga para las acciones que no editan un registro. */
  onReload?: () => void;
  /** Para lo que no es guardar un registro. */
  texts?: { other: string; locked: string };
}) {
  const { t } = useTranslation();
  const locked = useConfigSession((s) => s.key === null);
  if (!gone && !failure) return null;

  const code = readConfigError(failure)?.code;
  const unauthorized = failure instanceof ApiError && failure.isUnauthorized;
  // Sin el texto del central: pide rehacer el cambio, y acá lo escrito se conserva.
  const stale = !gone && !!onReload && code === "stale_revision";

  function title(): string {
    if (gone) return t("config.form.failure.gone");
    // Lo que no es una respuesta del central no se muestra: puede citar la clave.
    if (!(failure instanceof ApiError)) return t("config.unlock.unreachable");
    if (unauthorized) return texts?.locked ?? t("config.form.failure.locked");
    const known = TITLES[code ?? ""];
    return known ? t(known) : (texts?.other ?? t("config.form.failure.other"));
  }

  return (
    <div role="alert" className="grid justify-items-start gap-2 text-sm text-destructive">
      <p className="font-medium">{title()}</p>
      {!gone && !unauthorized && !stale && failure instanceof ApiError && (
        <p>{failure.userMessage}</p>
      )}
      {stale && (
        <>
          <p>{t("config.form.failure.staleHelp")}</p>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onReload}>
            {t("config.form.reload")}
          </Button>
        </>
      )}
      {unauthorized && locked && (
        <Button type="button" size="sm" variant="outline" onClick={onUnlock}>
          {t("config.unlock.submit")}
        </Button>
      )}
    </div>
  );
}
