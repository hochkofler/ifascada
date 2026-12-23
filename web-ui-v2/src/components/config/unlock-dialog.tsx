import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api-error";
import { readConfigError } from "@/lib/config-client";
import { useConfigSession } from "@/store/config-session";

/** Lo que admite un encabezado HTTP sin codificar: el central compara la clave tal como llega. */
const SENDABLE_KEY = /^[\x20-\x7e]*$/;

/** Pide nombre y clave de edición. Se abre cuando alguien quiere escribir sin sesión. */
export function UnlockDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("config.unlock.title")}</DialogTitle>
          <DialogDescription>{t("config.unlock.description")}</DialogDescription>
        </DialogHeader>
        {/* El contenido se desmonta al cerrar: la clave escrita no sobrevive al dialogo. */}
        <UnlockForm onOpenChange={onOpenChange} />
      </DialogContent>
    </Dialog>
  );
}

function UnlockForm({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const unlock = useConfigSession((s) => s.unlock);
  const [operator, setOperator] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; message?: string } | null>(null);

  function describe(failure: unknown) {
    // Lo que no es una respuesta de central no se muestra: el texto del navegador puede citar
    // encabezados, y ahi viaja la clave.
    if (!(failure instanceof ApiError)) return { title: t("config.unlock.unreachable") };
    const code = readConfigError(failure)?.code;
    const title =
      code === "edit_disabled"
        ? t("config.unlock.disabled")
        : failure.isUnauthorized
          ? t("config.unlock.badKey")
          : t("config.unlock.failed");
    return { title, message: failure.userMessage };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!SENDABLE_KEY.test(key)) {
      setError({ title: t("config.unlock.badCharacter"), message: t("config.unlock.allowed") });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await unlock(operator.trim(), key);
      onOpenChange(false);
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <div className="grid gap-2">
        <Label htmlFor="config-operator">{t("config.unlock.operator")}</Label>
        <Input
          id="config-operator"
          autoComplete="name"
          value={operator}
          onChange={(e) => setOperator(e.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="config-key">{t("config.unlock.key")}</Label>
        <Input
          id="config-key"
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      </div>
      {error && (
        <div role="alert" className="text-sm text-destructive">
          <p className="font-medium">{error.title}</p>
          {error.message && <p>{error.message}</p>}
        </div>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          {t("config.unlock.cancel")}
        </Button>
        <Button type="submit" disabled={busy || !operator.trim() || !key}>
          {t("config.unlock.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
