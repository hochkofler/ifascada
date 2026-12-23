import type { ReactNode } from "react";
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
import { FailureNotice } from "./failure-notice";
import { PanelBody, PanelFooter, PanelHeader } from "./panel-layout";
import { useNodeEditor, type CatalogNode, type NodeEditorOptions } from "./use-node-editor";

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
  const editor = useNodeEditor(options);
  const { base, json, busy } = editor;

  return (
    <Form {...editor.form}>
      <form noValidate onSubmit={editor.submit} className="flex min-h-0 flex-1 flex-col">
        <PanelHeader title={texts.title} description={texts.description} />
        <PanelBody>
          {texts.notice}
          {columnFields}
          {json ? (
            <AdvancedJson value={json.text} onChange={editor.editJson} invalid={json.invalid} />
          ) : (
            metadataFields
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="justify-self-start"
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
          {base && !json && (
            <StatusActions
              node={base}
              busy={busy}
              onToggle={() => void editor.toggleEnabled()}
              onRemove={() => void editor.remove()}
            />
          )}
        </PanelBody>
        <PanelFooter
          busy={busy}
          submitLabel={texts.submitLabel}
          closeLabel={texts.closeLabel}
          onClose={options.onClose}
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
