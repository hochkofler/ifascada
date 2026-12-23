import { useFormContext, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { configApi } from "@/lib/config-client";
import type { ConnectionNode } from "@/lib/config-schemas";
import {
  buildConnectionPatch,
  DRIVER_TYPES,
  readConnectionForm,
  toDriverType,
  usesFieldParser,
  type ConnectionFormValues,
  type DriverType,
} from "./connection-patch";
import { FieldGrid, SelectField, TextField } from "./form-fields";
import { code, integer, required, type FieldErrors, type FormValues } from "./form-rules";
import { NodeEditor, type EditorTexts } from "./node-editor";
import { CodeField, NameField } from "./identity-fields";
import type { NodeEditorOptions, NodeSpec } from "./use-node-editor";

type Values = ConnectionFormValues & { code: string; name: string; driver: DriverType };

const NEW_DRIVER: DriverType = "S7";

function validateTransport(v: Values): FieldErrors {
  switch (v.driver) {
    case "S7":
      return {
        host: required(v.host),
        port: integer(v.port, 1, 65535),
        rack: integer(v.rack, 0, 7),
        slot: integer(v.slot, 0, 31),
      };
    case "ModbusTCP":
      return {
        host: required(v.host),
        port: integer(v.port, 1, 65535),
        unitId: integer(v.unitId, 0, 255),
      };
    case "ModbusRTU":
    case "SerialAscii":
      return { serialPort: required(v.serialPort), baudRate: integer(v.baudRate, 1) };
    case "Simulator":
      return {};
  }
}

function validateScale(v: Values): FieldErrors {
  const line = v.frameMode === "line";
  return {
    // Un espacio es un terminador posible: solo se rechaza el vacío.
    terminator: line && v.terminator === "" ? required("") : null,
    startRegex: line ? null : required(v.startRegex),
    endRegex: line ? null : required(v.endRegex),
    maxLen: integer(v.maxLen, 1),
    readTimeoutMs: integer(v.readTimeoutMs, 1),
    regex: required(v.regex),
    signGroup: integer(v.signGroup, 0),
    valueGroup: integer(v.valueGroup, 0),
    unitGroup: integer(v.unitGroup, 0),
  };
}

function validate(values: FormValues): FieldErrors {
  const v = values as Values;
  return {
    code: code(v.code),
    name: required(v.name),
    ...validateTransport(v),
    ...(v.driver === "SerialAscii" ? validateScale(v) : {}),
    requestTimeoutMs: integer(v.requestTimeoutMs, 1),
    reconnectDelayMs: integer(v.reconnectDelayMs, 1),
    maxRetries: v.maxRetries.trim() === "" ? null : integer(v.maxRetries, 0),
  };
}

function connectionSpec(edge: string): NodeSpec<ConnectionNode> {
  return {
    entity: "connection",
    values: (node) => {
      // Solo se abren conexiones editables, que son las de un driver soportado.
      const driver = (node && toDriverType(node.driver_type)) ?? NEW_DRIVER;
      return {
        code: node?.code ?? "",
        name: node?.name ?? "",
        driver,
        ...readConnectionForm(driver, node?.metadata_json ?? {}),
      };
    },
    validate,
    metadataFields: Object.keys(readConnectionForm(NEW_DRIVER, {})),
    metadataPatch: (metadata, before, after) => {
      const { driver, ...values } = after as Values;
      const from = (before as Values | null) ?? readConnectionForm(driver, metadata);
      return buildConnectionPatch(driver, metadata, from, values);
    },
    label: (field) => `config.form.connection.${field.replace(/Ms$/, "")}`,
    options: {
      parity: "config.form.connection.parities",
      frameMode: "config.form.connection.frameModes",
    },
    create: (values, metadata_json) =>
      configApi.createConnection(edge, {
        code: values.code!.trim(),
        name: values.name!,
        driver_type: values.driver!,
        metadata_json,
      }),
  };
}

function DriverField({ editing }: { editing: boolean }) {
  const { t } = useTranslation();
  const { getValues, setValue } = useFormContext<FormValues>();

  /** Pone los valores por defecto del driver nuevo donde la persona no escribió nada. */
  function pick(next: string) {
    const current = getValues();
    const old: FormValues = readConnectionForm(current.driver as DriverType, {});
    const fresh: FormValues = readConnectionForm(next as DriverType, {});
    for (const [name, value] of Object.entries(fresh)) {
      if (current[name] === old[name]) setValue(name, value);
    }
    setValue("driver", next, { shouldDirty: true });
  }

  return (
    <SelectField
      name="driver"
      label={t("config.form.connection.driver")}
      hint={editing ? t("config.form.connection.driverFixed") : undefined}
      disabled={editing}
      onPick={pick}
      options={DRIVER_TYPES.map((driver) => ({
        value: driver,
        label: t(`config.form.connection.drivers.${driver}`),
      }))}
    />
  );
}

function SerialFields() {
  const { t } = useTranslation();
  const numbers = (values: number[]) =>
    values.map((value) => ({ value: String(value), label: String(value) }));
  return (
    <>
      <TextField
        name="serialPort"
        label={t("config.form.connection.serialPort")}
        hint={t("config.form.connection.serialPortHint")}
      />
      <TextField name="baudRate" label={t("config.form.connection.baudRate")} numeric />
      <SelectField
        name="dataBits"
        label={t("config.form.connection.dataBits")}
        options={numbers([5, 6, 7, 8])}
      />
      <SelectField
        name="parity"
        label={t("config.form.connection.parity")}
        options={["N", "E", "O"].map((value) => ({
          value,
          label: t(`config.form.connection.parities.${value}`),
        }))}
      />
      <SelectField
        name="stopBits"
        label={t("config.form.connection.stopBits")}
        options={numbers([1, 2])}
      />
    </>
  );
}

function TransportFields({ driver }: { driver: DriverType }) {
  const { t } = useTranslation();
  if (driver === "ModbusRTU" || driver === "SerialAscii") return <SerialFields />;
  if (driver === "Simulator") {
    return (
      <TextField
        name="tagIds"
        label={t("config.form.connection.tagIds")}
        hint={t("config.form.connection.tagIdsHint")}
      />
    );
  }
  return (
    <>
      <TextField name="host" label={t("config.form.connection.host")} />
      <TextField name="port" label={t("config.form.connection.port")} numeric />
      {driver === "S7" ? (
        <>
          <TextField name="rack" label={t("config.form.connection.rack")} numeric />
          <TextField name="slot" label={t("config.form.connection.slot")} numeric />
        </>
      ) : (
        <TextField name="unitId" label={t("config.form.connection.unitId")} numeric />
      )}
    </>
  );
}

function ScaleFields({ fieldParser }: { fieldParser: boolean }) {
  const { t } = useTranslation();
  const line = useWatch<FormValues>({ name: "frameMode" }) === "line";
  return (
    <>
      <FieldGrid title={t("config.form.connection.frame")}>
        <SelectField
          name="frameMode"
          label={t("config.form.connection.frameMode")}
          options={["line", "block"].map((value) => ({
            value,
            label: t(`config.form.connection.frameModes.${value}`),
          }))}
        />
        {line ? (
          <TextField
            name="terminator"
            label={t("config.form.connection.terminator")}
            hint={t("config.form.connection.terminatorHint")}
            mono
          />
        ) : (
          <>
            <TextField name="startRegex" label={t("config.form.connection.startRegex")} mono />
            <TextField name="endRegex" label={t("config.form.connection.endRegex")} mono />
          </>
        )}
        <TextField name="maxLen" label={t("config.form.connection.maxLen")} numeric />
        <TextField name="readTimeoutMs" label={t("config.form.connection.readTimeout")} numeric />
      </FieldGrid>
      {fieldParser ? (
        <p className="text-sm text-muted-foreground">{t("config.form.connection.fieldParser")}</p>
      ) : (
        <FieldGrid title={t("config.form.connection.parser")}>
          <div className="sm:col-span-2">
            <TextField
              name="regex"
              label={t("config.form.connection.regex")}
              hint={t("config.form.connection.regexHint")}
              mono
            />
          </div>
          <TextField name="signGroup" label={t("config.form.connection.signGroup")} numeric />
          <TextField name="valueGroup" label={t("config.form.connection.valueGroup")} numeric />
          <TextField name="unitGroup" label={t("config.form.connection.unitGroup")} numeric />
        </FieldGrid>
      )}
    </>
  );
}

function ConnectionFields({ node }: { node: ConnectionNode | undefined }) {
  const { t } = useTranslation();
  const driver = useWatch<FormValues>({ name: "driver" }) as DriverType;
  return (
    <>
      <FieldGrid title={t("config.form.connection.transport")}>
        <DriverField editing={node !== undefined} />
        <TransportFields driver={driver} />
      </FieldGrid>
      {driver === "SerialAscii" && (
        <ScaleFields fieldParser={usesFieldParser(node?.metadata_json ?? {})} />
      )}
      <FieldGrid title={t("config.form.connection.timing")}>
        <TextField
          name="requestTimeoutMs"
          label={t("config.form.connection.requestTimeout")}
          hint={t("config.form.connection.requestTimeoutHint")}
          numeric
        />
        <TextField
          name="reconnectDelayMs"
          label={t("config.form.connection.reconnectDelay")}
          numeric
        />
        <TextField
          name="maxRetries"
          label={t("config.form.connection.maxRetries")}
          hint={t("config.form.connection.maxRetriesHint")}
          numeric
        />
      </FieldGrid>
    </>
  );
}

export function ConnectionForm({
  texts,
  ...options
}: Omit<NodeEditorOptions<ConnectionNode>, "spec"> & { texts: EditorTexts }) {
  const { node } = options;
  return (
    <NodeEditor
      {...options}
      texts={texts}
      spec={connectionSpec(options.edge)}
      columnFields={
        <FieldGrid>
          <CodeField node={node} />
          <NameField mirrorCode={!node} />
        </FieldGrid>
      }
      metadataFields={<ConnectionFields node={node} />}
    />
  );
}
