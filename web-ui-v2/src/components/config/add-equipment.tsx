import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { EdgeTree } from "@/lib/config-schemas";
import { ConnectionForm } from "./connection-form";
import { toDriverType, type DriverType } from "./connection-patch";
import { DeviceForm, type ConnectionRef } from "./device-form";
import type { EditorTexts } from "./node-editor";
import { PanelBody, PanelHeader } from "./panel-layout";
import { TagForm } from "./tag-form";

/** Alta de tags, uno tras otro, sobre un equipo. */
export function AddTags({
  step,
  onClose,
  ...target
}: {
  edge: string;
  site: string;
  connection: ConnectionRef;
  deviceCode: string;
  /** Texto del paso, cuando viene de «Agregar equipo». */
  step?: string;
  onLocked: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [added, setAdded] = useState<string[]>([]);

  return (
    <TagForm
      // Cada tag empieza con un formulario en blanco.
      key={added.length}
      {...target}
      onCreated={({ name }) => setAdded([...added, name])}
      onClose={onClose}
      texts={{
        title: t("config.actions.addTagTo", { name: target.deviceCode }),
        description: step,
        submitLabel: t("config.form.add.saveTag"),
        closeLabel: added.length > 0 || step ? t("config.form.add.finish") : undefined,
        notice: added.length > 0 && (
          <p role="status" className="text-sm text-success">
            {t("config.form.add.tagsAdded", { names: added.join(", ") })}
          </p>
        ),
      }}
    />
  );
}

type Step =
  | { kind: "pick" }
  | { kind: "connection" }
  | { kind: "device"; connection: ConnectionRef }
  | { kind: "tags"; connection: ConnectionRef; deviceCode: string };

function PickConnection({
  connections,
  onPick,
  onNew,
}: {
  connections: ConnectionRef[];
  onPick: (connection: ConnectionRef) => void;
  onNew: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <PanelHeader
        title={t("config.actions.addEquipment")}
        description={t("config.form.add.step1")}
      />
      <PanelBody>
        <Button type="button" onClick={onNew}>
          {t("config.form.add.newConnection")}
        </Button>
        <p className="text-sm text-muted-foreground">{t("config.form.add.orExisting")}</p>
        <ul className="grid gap-2">
          {connections.map((connection) => (
            <li key={connection.code}>
              <Button
                type="button"
                variant="outline"
                className="w-full justify-between"
                aria-label={t("config.form.add.useConnection", { name: connection.code })}
                onClick={() => onPick(connection)}
              >
                <span>{connection.code}</span>
                <span className="text-muted-foreground">{connection.driver}</span>
              </Button>
            </li>
          ))}
        </ul>
      </PanelBody>
    </>
  );
}

/** Conexión (nueva o existente) → equipo → tags. Cada paso queda guardado en el borrador. */
export function AddEquipment({
  tree,
  onLocked,
  onClose,
}: {
  /** Copia tomada al abrir. */
  tree: EdgeTree;
  onLocked: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const existing = tree.connections.flatMap((node): ConnectionRef[] => {
    const driver = node.editable ? toDriverType(node.driver_type) : null;
    return driver ? [{ code: node.code, driver, metadata: node.metadata_json }] : [];
  });
  const [step, setStep] = useState<Step>({ kind: existing.length > 0 ? "pick" : "connection" });
  const common = { edge: tree.edge.edge_code, onLocked, onClose };
  const texts = (description: string): EditorTexts => ({
    title: t("config.actions.addEquipment"),
    description,
    submitLabel: t("config.form.add.next"),
  });

  switch (step.kind) {
    case "pick":
      return (
        <PickConnection
          connections={existing}
          onPick={(connection) => setStep({ kind: "device", connection })}
          onNew={() => setStep({ kind: "connection" })}
        />
      );
    case "connection":
      return (
        <ConnectionForm
          {...common}
          texts={texts(t("config.form.add.step1"))}
          onCreated={({ code, values, metadata }) =>
            setStep({
              kind: "device",
              connection: { code, driver: values.driver as DriverType, metadata },
            })
          }
        />
      );
    case "device":
      return (
        <DeviceForm
          {...common}
          texts={texts(t("config.form.add.step2", { connection: step.connection.code }))}
          connection={step.connection}
          onCreated={({ code }) =>
            setStep({ kind: "tags", connection: step.connection, deviceCode: code })
          }
        />
      );
    case "tags":
      return (
        <AddTags
          {...common}
          site={tree.edge.site_code}
          connection={step.connection}
          deviceCode={step.deviceCode}
          step={t("config.form.add.step3")}
        />
      );
  }
}
