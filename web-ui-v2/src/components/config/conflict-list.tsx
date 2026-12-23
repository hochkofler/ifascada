import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

export type ConflictItem = { id: string; label: string; central: string; mine: string };

function Choice({
  item,
  onChoose,
}: {
  item: ConflictItem;
  onChoose: (pick: "central" | "mine") => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const options = [
    { pick: "central", title: "config.form.conflict.central", action: "config.form.conflict.keep" },
    { pick: "mine", title: "config.form.conflict.mine", action: "config.form.conflict.use" },
  ] as const;
  return (
    <div role="group" aria-labelledby={id} className="grid gap-2 rounded-md border p-3">
      <p id={id} className="text-sm font-medium break-words">
        {item.label}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {options.map(({ pick, title, action }) => (
          <div key={pick} className="grid min-w-0 content-between justify-items-start gap-2">
            <div className="grid w-full min-w-0 gap-1">
              <p className="text-xs text-muted-foreground">{t(title)}</p>
              <pre className="max-h-40 overflow-auto rounded bg-muted p-2 text-xs break-words whitespace-pre-wrap">
                {item[pick]}
              </pre>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => onChoose(pick)}>
              {t(action)}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Lo que dos personas cambiaron a la vez. No se puede guardar hasta elegir en cada uno. */
export function ConflictList({
  items,
  onChoose,
}: {
  items: ConflictItem[];
  onChoose: (id: string, pick: "central" | "mine") => void;
}) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  return (
    <section role="alert" className="grid gap-3">
      <p className="text-sm font-medium text-destructive">{t("config.form.conflict.title")}</p>
      {items.map((item) => (
        <Choice key={item.id} item={item} onChoose={(pick) => onChoose(item.id, pick)} />
      ))}
    </section>
  );
}
