import { useTranslation } from "react-i18next";
import { configApi } from "@/lib/config-client";
import type { DeviceNode } from "@/lib/config-schemas";
import type { DriverType } from "./connection-patch";
import { FieldGrid, TextField } from "./form-fields";
import { code, integer, required } from "./form-rules";
import { CodeField, NameField } from "./identity-fields";
import { isJsonObject, type JsonObject } from "./json-object";
import { NodeEditor, type EditorTexts } from "./node-editor";
import type { NodeEditorOptions, NodeSpec } from "./use-node-editor";

/** Lo que equipos y tags necesitan saber de su conexión. */
export type ConnectionRef = { code: string; driver: DriverType; metadata: JsonObject };

function readSlaveId(metadata: JsonObject): string {
  const slave = isJsonObject(metadata.modbus) ? metadata.modbus.slave_id : undefined;
  return typeof slave === "number" || typeof slave === "string" ? String(slave) : "";
}

function deviceSpec(edge: string, connection: ConnectionRef): NodeSpec<DeviceNode> {
  const { protocol } = connection.metadata;
  // Con un esclavo común en la conexión, el del equipo es opcional.
  const shared = isJsonObject(protocol) && typeof protocol.unit_id === "number";

  return {
    entity: "device",
    values: (node) => ({
      code: node?.code ?? "",
      name: node?.name ?? "",
      slaveId: readSlaveId(node?.metadata_json ?? {}),
    }),
    validate: (v) => ({
      code: code(v.code!),
      name: required(v.name!),
      slaveId:
        connection.driver !== "ModbusRTU" || (shared && v.slaveId === "")
          ? null
          : integer(v.slaveId!, 1, 247),
    }),
    metadataFields: ["slaveId"],
    metadataPatch: (_metadata, before, after) => {
      const slave = after.slaveId!.trim();
      if (slave === (before?.slaveId ?? "")) return {};
      const slave_id = slave === "" ? null : /^\d+$/.test(slave) ? Number(slave) : slave;
      return { modbus: { slave_id } };
    },
    label: (field) => `config.form.device.${field}`,
    create: (values, metadata_json) =>
      configApi.createDevice(edge, {
        code: values.code!.trim(),
        name: values.name!,
        connection_code: connection.code,
        metadata_json,
      }),
  };
}

export function DeviceForm({
  texts,
  connection,
  ...options
}: Omit<NodeEditorOptions<DeviceNode>, "spec"> & {
  texts: EditorTexts;
  connection: ConnectionRef;
}) {
  const { t } = useTranslation();
  const { node } = options;
  return (
    <NodeEditor
      {...options}
      texts={texts}
      spec={deviceSpec(options.edge, connection)}
      columnFields={
        <FieldGrid>
          <CodeField node={node} />
          <NameField mirrorCode={!node} />
        </FieldGrid>
      }
      metadataFields={
        connection.driver === "ModbusRTU" && (
          <FieldGrid>
            <TextField
              name="slaveId"
              label={t("config.form.device.slaveId")}
              hint={t("config.form.device.slaveIdHint")}
              numeric
            />
          </FieldGrid>
        )
      }
    />
  );
}
