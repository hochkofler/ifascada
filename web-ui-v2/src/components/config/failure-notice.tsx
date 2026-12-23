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
}: {
  failure: unknown;
  /** El registro ya no está en el central. */
  gone?: boolean;
  busy: boolean;
  onUnlock: () => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const locked = useConfigSession((s) => s.key === null);
  if (!gone && !failure) return null;

  const code = readConfigError(failure)?.code;
  const unauthorized = failure instanceof ApiError && failure.isUnauthorized;
  const stale = !gone && code === "stale_revision";

  function title(): string {
    if (gone) return t("config.form.failure.gone");
    // Lo que no es una respuesta del central no se muestra: puede citar la clave.
    if (!(failure instanceof ApiError)) return t("config.unlock.unreachable");
    if (unauthorized) return t("config.form.failure.locked");
    return t(TITLES[code ?? ""] ?? "config.form.failure.other");
  }

  return (
    <div role="alert" className="grid justify-items-start gap-2 text-sm text-destructive">
      <p className="font-medium">{title()}</p>
      {!gone && !unauthorized && failure instanceof ApiError && <p>{failure.userMessage}</p>}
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
