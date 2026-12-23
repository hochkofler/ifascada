import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import { AdvancedJson } from "./advanced-json";
import { ConflictList, type ConflictItem } from "./conflict-list";
import { FailureNotice } from "./failure-notice";
import { PanelBody, PanelFooter, PanelHeader } from "./panel-layout";
import { conflictId, type Conflict } from "./rebase";
import {
  useNodeEditor,
  type CatalogNode,
  type NodeEditorOptions,
  type NodeSpec,
} from "./use-node-editor";

/** Textos del panel. En «Agregar equipo» cambian según el paso. */
export type EditorTexts = {
  title: string;
  description?: string;
  submitLabel?: string;
  closeLabel?: string;
  /** Aviso arriba del formulario, por ejemplo lo que ya se guardó. */
  notice?: ReactNode;
};

function StatusActions({
  node,
  busy,
  onToggle,
  onRemove,
}: {
  node: CatalogNode;
  busy: boolean;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="grid gap-2 border-t pt-4">
      <p className="text-sm text-muted-foreground">
        {t(node.ever_published ? "config.form.status.published" : "config.form.status.draft")}
      </p>
      <div className="flex flex-wrap gap-2">
        {(node.ever_published || !node.enabled) && (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onToggle}>
            {t(node.enabled ? "config.form.status.disable" : "config.form.status.enable")}
          </Button>
        )}
        {!node.ever_published && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" size="sm" variant="destructive" disabled={busy}>
                {t("config.form.status.delete")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t("config.form.status.deleteTitle", { name: node.name })}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {t("config.form.status.deleteHelp")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("config.unlock.cancel")}</AlertDialogCancel>
                <AlertDialogAction onClick={onRemove}>
                  {t("config.form.status.delete")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
    </section>
  );
}

/** Nombra cada conflicto como lo hace el formulario, o por su ruta si está en el JSON. */
function useConflictItems<N extends CatalogNode>(
  conflicts: Conflict[],
  spec: NodeSpec<N>
): ConflictItem[] {
  const { t } = useTranslation();
  return conflicts.map((conflict) => {
    const id = conflictId(conflict);
    if ("field" in conflict) {
      const { field } = conflict;
      const options = spec.options?.[field];
      const show = (value: string) => {
        if (value.trim() === "") return t("config.form.conflict.empty");
        return options ? t(`${options}.${value}`, { defaultValue: value }) : value;
      };
      const label = t(field === "name" ? "config.form.name" : spec.label(field));
      return { id, label, central: show(conflict.central), mine: show(conflict.mine) };
    }
    const show = (value: unknown) =>
      value === undefined ? t("config.form.conflict.absent") : JSON.stringify(value, null, 2);
    const label = conflict.path.join(" › ");
    return { id, label, central: show(conflict.central), mine: show(conflict.mine) };
  });
}

/** Alta o edición de un nodo del catálogo. Va dentro de un `Sheet`. */
export function NodeEditor<N extends CatalogNode>({
  texts,
  columnFields,
  metadataFields,
  ...options
}: NodeEditorOptions<N> & {
  texts: EditorTexts;
  columnFields: ReactNode;
  /** Los que se reemplazan por el JSON. */
  metadataFields: ReactNode;
}) {
  const { t } = useTranslation();
  const advancedId = useId();
  const editor = useNodeEditor(options);
  const { base, json, busy } = editor;
  const conflicts = useConflictItems(editor.conflicts, options.spec);
  const undecided = conflicts.length > 0;

  return (
    <Form {...editor.form}>
      <form noValidate onSubmit={editor.submit} className="flex min-h-0 flex-1 flex-col">
        <PanelHeader title={texts.title} description={texts.description} />
        <PanelBody>
          {texts.notice}
          <ConflictList items={conflicts} onChoose={editor.resolve} />
          {columnFields}
          {!json && metadataFields}
          <section aria-labelledby={advancedId} className="grid gap-2 border-t pt-4">
            <h3 id={advancedId} className="text-sm font-medium">
              {t("config.form.json.section")}
            </h3>
            {json ? (
              <AdvancedJson
                value={json.text}
                onChange={editor.editJson}
                invalid={json.invalid}
                // Mientras se guarda o recarga, lo que se escribiera se perdería.
                readOnly={busy || undecided}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {t(`config.form.json.about.${options.spec.entity}`)}
              </p>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="justify-self-start"
              // Abierto a mitad de una recarga, el JSON saldría de los datos viejos.
              disabled={busy || undecided}
              onClick={json ? editor.closeJson : editor.openJson}
            >
              {t(
                !json
                  ? "config.form.json.open"
                  : json.changed
                    ? "config.form.json.discard"
                    : "config.form.json.close"
              )}
            </Button>
          </section>
          {base && !json && (
            <StatusActions
              node={base}
              busy={busy || undecided}
              onToggle={() => void editor.toggleEnabled()}
              onRemove={() => void editor.remove()}
            />
          )}
        </PanelBody>
        <PanelFooter
          blocked={busy || undecided}
          submitLabel={texts.submitLabel}
          closeLabel={texts.closeLabel}
        >
          <FailureNotice
            failure={editor.failure}
            gone={editor.gone}
            busy={busy}
            onUnlock={options.onLocked}
            onReload={() => void editor.reload()}
          />
        </PanelFooter>
      </form>
    </Form>
  );
}
