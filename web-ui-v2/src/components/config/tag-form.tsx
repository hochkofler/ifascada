import { useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { configApi } from "@/lib/config-client";
import type { TagNode } from "@/lib/config-schemas";
import { AddressFields } from "./address-fields";
import { CANONICAL_RE, proposeCanonical, proposeTagCode } from "./code-proposals";
import { usesFieldParser, type DriverType } from "./connection-patch";
import type { ConnectionRef } from "./device-form";
import { FieldGrid, SelectField, TextField } from "./form-fields";
import { code, integer, required, type FieldError, type FormValues } from "./form-rules";
import { CodeField, NameField } from "./identity-fields";
import type { JsonObject } from "./json-object";
import { NodeEditor, type EditorTexts } from "./node-editor";
import {
  formatAddress,
  newAddress,
  parseAddress,
  type AddressFields as Address,
} from "./tag-address";
import {
  buildTagMetadataPatch,
  readUpdateFields,
  suggestValueType,
  UPDATE_MODES,
  usesInterval,
  VALUE_TYPES,
  type TagMetadataFields,
} from "./tag-metadata";
import type { NodeEditorOptions, NodeSpec } from "./use-node-editor";
import { useProposal } from "./use-proposal";

const VALUE_TYPE_ALIAS: Record<string, string> = { int: "integer", bool: "boolean", str: "string" };

function readValueType(stored: string): string {
  const type = stored.trim().toLowerCase();
  return VALUE_TYPE_ALIAS[type] ?? type;
}

function initialAddress({ driver, metadata }: ConnectionRef): Address | null {
  // Con parser por campos las salidas de la balanza no existen: hay que nombrar uno.
  if (driver === "SerialAscii" && usesFieldParser(metadata)) return { area: "field", type: "" };
  return newAddress(driver);
}

function validateSource(driver: DriverType, source: string): FieldError | null {
  if (driver === "Simulator" || source.trim() === "") return required(source);
  return parseAddress(driver, source) ? null : { key: "config.form.errors.address" };
}

function newTag(connection: ConnectionRef): FormValues {
  const address = initialAddress(connection);
  return {
    code: "",
    name: "",
    canonical: "",
    // El simulador no lee la dirección, pero el central la exige.
    source: address ? formatAddress(connection.driver, address) : "sim",
    valueType: "float",
    unit: "",
    ...readUpdateFields({}),
    // Una balanza envía sola cada trama: no hay nada que sondear.
    ...(connection.driver === "SerialAscii" ? { updateMode: "on_message" } : {}),
  };
}

function tagSpec(edge: string, connection: ConnectionRef, deviceCode: string): NodeSpec<TagNode> {
  return {
    entity: "tag",
    values: (node) =>
      node
        ? {
            code: node.code,
            name: node.name,
            canonical: node.canonical ?? "",
            source: node.source,
            valueType: readValueType(node.value_type),
            unit: node.unit ?? "",
            ...readUpdateFields(node.metadata_json),
          }
        : newTag(connection),
    validate: (v) => ({
      code: code(v.code!),
      name: required(v.name!),
      canonical: CANONICAL_RE.test(v.canonical!.trim())
        ? null
        : { key: "config.form.errors.canonical" },
      source: validateSource(connection.driver, v.source!),
      intervalMs: usesInterval(v.updateMode!) ? integer(v.intervalMs!, 1) : null,
    }),
    metadataFields: ["updateMode", "intervalMs"],
    columns: (before, after) => {
      const changes: JsonObject = {};
      const changed = (name: string) => after[name] !== before[name];
      if (changed("canonical")) changes.canonical = after.canonical!.trim();
      if (changed("source")) changes.source = after.source!.trim();
      if (changed("valueType")) changes.value_type = after.valueType;
      if (changed("unit")) changes.unit = after.unit!.trim() || null;
      return changes;
    },
    metadataPatch: (metadata, before, after) =>
      buildTagMetadataPatch(
        metadata,
        (before as TagMetadataFields | null) ?? { source: "", ...readUpdateFields({}) },
        after as TagMetadataFields
      ),
    label: (field) =>
      field === "source"
        ? "config.form.address.full"
        : `config.form.tag.${field.replace(/Ms$/, "")}`,
    options: {
      valueType: "config.form.tag.valueTypes",
      updateMode: "config.form.tag.updateModes",
    },
    create: (values, metadata_json) =>
      configApi.createTag(edge, {
        code: values.code!.trim(),
        name: values.name!,
        device_code: deviceCode,
        canonical: values.canonical!.trim(),
        value_type: values.valueType!,
        source: values.source!.trim(),
        unit: values.unit!.trim() || null,
        metadata_json,
      }),
  };
}

type TagContext = { site: string; deviceCode: string; connection: ConnectionRef };

/** Mientras no se escriban, el código, el nombre canónico y el tipo salen de los otros campos. */
function TagProposals({ site, deviceCode, connection }: TagContext) {
  const name = useWatch<FormValues>({ name: "name" }) as string;
  const source = useWatch<FormValues>({ name: "source" }) as string;
  const named = name.trim() !== "";
  useProposal("code", named ? proposeTagCode(deviceCode, name) : "");
  useProposal(
    "canonical",
    named ? proposeCanonical({ site, device: deviceCode, signal: name }) : ""
  );
  useProposal("valueType", suggestValueType(connection.driver, source));
  return null;
}

function TagColumns({ node, context }: { node: TagNode | undefined; context: TagContext }) {
  const { t } = useTranslation();
  const { connection } = context;
  return (
    <>
      {!node && <TagProposals {...context} />}
      <FieldGrid>
        <NameField />
        <CodeField node={node} />
        <div className="sm:col-span-2">
          <TextField
            name="canonical"
            label={t("config.form.tag.canonical")}
            hint={t("config.form.tag.canonicalHint")}
            mono
          />
        </div>
      </FieldGrid>
      <AddressFields
        driver={connection.driver}
        initial={node ? null : initialAddress(connection)}
      />
      <FieldGrid>
        <SelectField
          name="valueType"
          label={t("config.form.tag.valueType")}
          options={VALUE_TYPES.map((value) => ({
            value,
            label: t(`config.form.tag.valueTypes.${value}`),
          }))}
        />
        <TextField name="unit" label={t("config.form.tag.unit")} />
      </FieldGrid>
    </>
  );
}

function TagUpdateFields() {
  const { t } = useTranslation();
  const mode = useWatch<FormValues>({ name: "updateMode" }) as string;
  return (
    <FieldGrid>
      <SelectField
        name="updateMode"
        label={t("config.form.tag.updateMode")}
        options={UPDATE_MODES.map((value) => ({
          value,
          label: t(`config.form.tag.updateModes.${value}`),
        }))}
      />
      {usesInterval(mode) && (
        <TextField name="intervalMs" label={t("config.form.tag.interval")} numeric />
      )}
    </FieldGrid>
  );
}

export function TagForm({
  texts,
  connection,
  site,
  deviceCode,
  ...options
}: Omit<NodeEditorOptions<TagNode>, "spec"> & { texts: EditorTexts } & TagContext) {
  return (
    <NodeEditor
      {...options}
      texts={texts}
      spec={tagSpec(options.edge, connection, deviceCode)}
      columnFields={<TagColumns node={options.node} context={{ site, deviceCode, connection }} />}
      metadataFields={<TagUpdateFields />}
    />
  );
}
