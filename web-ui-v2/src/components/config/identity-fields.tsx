import { useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { TextField } from "./form-fields";
import type { FormValues } from "./form-rules";
import type { CatalogNode } from "./use-node-editor";
import { useProposal } from "./use-proposal";

/** El código se elige una vez: el historial se guarda por él y el central no lo cambia. */
export function CodeField({ node }: { node: CatalogNode | undefined }) {
  const { t } = useTranslation();
  const hint = !node
    ? "config.form.codeNew"
    : node.ever_published
      ? "config.form.codePublished"
      : "config.form.codeDraft";
  return (
    <TextField name="code" label={t("config.form.code")} hint={t(hint)} readOnly={!!node} mono />
  );
}

export function NameField({ mirrorCode = false }: { mirrorCode?: boolean }) {
  const { t } = useTranslation();
  const code = useWatch<FormValues>({ name: "code" }) as string;
  useProposal("name", mirrorCode ? code : null);
  return <TextField name="name" label={t("config.form.name")} />;
}
