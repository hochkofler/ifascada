import { useState } from "react";
import { useForm, type FieldErrors as RhfErrors } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Form } from "@/components/ui/form";
import { configApi } from "@/lib/config-client";
import type { EdgeSummary } from "@/lib/config-schemas";
import { ConflictList } from "./conflict-list";
import { FailureNotice } from "./failure-notice";
import { FieldGrid, TextField } from "./form-fields";
import { code, required } from "./form-rules";
import { PanelBody, PanelFooter, PanelHeader } from "./panel-layout";
import { useUnsavedChanges } from "./panel-context";
import { useConfigWrite } from "./use-config-write";

type Values = { site: string; code: string; name: string };

/** Alta de un edge, o cambio de nombre: el código y el sitio no se editan. */
export function EdgeForm({
  edge,
  sites,
  onLocked,
  onCreated,
  onClose,
}: {
  /** Copia tomada al abrir. Sin ella es un alta. */
  edge?: EdgeSummary;
  /** Sitios de los edges que ya existen, como sugerencia. */
  sites: string[];
  onLocked: () => void;
  onCreated: (edge: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [base, setBase] = useState(edge);
  /** El nombre que puso otra persona mientras se escribía uno distinto. */
  const [theirName, setTheirName] = useState<string | null>(null);
  const { busy, failure, run, write } = useConfigWrite(onLocked);
  const form = useForm<Values>({
    defaultValues: {
      site: edge?.site_code ?? sites[0] ?? "",
      code: edge?.edge_code ?? "",
      name: edge?.name ?? "",
    },
    resolver: (values) => {
      const checks = edge
        ? { name: required(values.name) }
        : { site: required(values.site), code: code(values.code), name: required(values.name) };
      const errors: RhfErrors<Values> = {};
      for (const [name, error] of Object.entries(checks)) {
        if (error) errors[name as keyof Values] = { type: "validate", message: t(error.key) };
      }
      return Object.keys(errors).length > 0 ? { values: {}, errors } : { values, errors: {} };
    },
  });

  useUnsavedChanges(Object.keys(form.formState.dirtyFields).length > 0);

  async function save(values: Values) {
    if (theirName !== null) return;
    const name = values.name.trim();
    if (!base) {
      const created = await write(() =>
        configApi.createEdge({ site_code: values.site.trim(), edge_code: values.code.trim(), name })
      );
      if (created) onCreated(created.code);
      return;
    }
    if (name === base.name) return onClose();
    const saved = await write(() =>
      configApi.updateEdge(base.edge_code, { revision: base.revision, name })
    );
    if (saved) onClose();
  }

  async function reload() {
    const tree = base && (await run(() => configApi.getTree(base.edge_code)));
    if (!tree) return;
    const written = form.getValues("name");
    const { name } = tree.edge;
    if (written === base.name) form.setValue("name", name);
    else if (name !== base.name && name !== written) setTheirName(name);
    setBase(tree.edge);
  }

  const title = edge
    ? t("config.actions.editNamed", { name: edge.name })
    : t("config.actions.addEdge");

  return (
    <Form {...form}>
      <form noValidate onSubmit={form.handleSubmit(save)} className="flex min-h-0 flex-1 flex-col">
        <PanelHeader
          title={title}
          description={t(edge ? "config.form.edge.editHelp" : "config.form.edge.newHelp")}
        />
        <PanelBody>
          {theirName !== null && (
            <ConflictList
              items={[
                {
                  id: "name",
                  label: t("config.form.name"),
                  central: theirName,
                  mine: form.getValues("name"),
                },
              ]}
              onChoose={(_id, pick) => {
                if (pick === "central") form.setValue("name", theirName, { shouldDirty: true });
                setTheirName(null);
              }}
            />
          )}
          <FieldGrid>
            <TextField
              name="site"
              label={t("config.form.edge.site")}
              readOnly={!!edge}
              list={edge ? undefined : sites}
            />
            <TextField name="code" label={t("config.form.code")} readOnly={!!edge} mono />
            <TextField name="name" label={t("config.form.name")} />
          </FieldGrid>
        </PanelBody>
        <PanelFooter blocked={busy || theirName !== null}>
          <FailureNotice
            failure={failure}
            busy={busy}
            onUnlock={onLocked}
            onReload={() => void reload()}
          />
        </PanelFooter>
      </form>
    </Form>
  );
}
