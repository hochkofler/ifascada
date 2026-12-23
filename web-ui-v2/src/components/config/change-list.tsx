import { useId } from "react";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusTone } from "@/components/status-badge";
import type { ConfigChange } from "@/lib/config-schemas";
import { showControlChars } from "./connection-patch";

/** Nombres de los campos más comunes; el resto se muestra con su ruta. */
const FIELD_LABELS: Record<string, string> = {
  name: "config.form.name",
  enabled: "config.review.fields.enabled",
  connection_code: "config.review.entity.connection",
  device_code: "config.review.entity.device",
  driver_type: "config.form.connection.driver",
  timeout_ms: "config.form.connection.requestTimeout",
  reconnect_delay_ms: "config.form.connection.reconnectDelay",
  max_retries: "config.form.connection.maxRetries",
  "transport.host": "config.form.connection.host",
  "transport.port": "config.form.connection.port",
  "transport.serial.port": "config.form.connection.serialPort",
  "transport.serial.baud_rate": "config.form.connection.baudRate",
  "modbus.slave_id": "config.form.device.slaveId",
  canonical: "config.form.tag.canonical",
  source: "config.form.address.title",
  value_type: "config.form.tag.valueType",
  unit: "config.form.tag.unit",
  update_mode: "config.form.tag.updateMode",
  interval_ms: "config.form.tag.interval",
};

const KIND_TONE: Record<ConfigChange["kind"], StatusTone> = {
  added: "ok",
  changed: "warn",
  removed: "bad",
};

function Value({ title, path, value }: { title: string; path: string; value: unknown }) {
  const { t } = useTranslation();

  function text(): string {
    // Contrato: `null` es que el campo no existe; un `null` explícito llega como el texto "null".
    if (value === null || value === undefined) return t("config.form.conflict.absent");
    if (value === "null") {
      return t(path === "max_retries" ? "config.review.unlimited" : "config.review.explicitNull");
    }
    if (value === "") return t("config.form.conflict.empty");
    if (typeof value === "boolean") return t(value ? "config.tree.yes" : "config.tree.no");
    if (typeof value === "string") return showControlChars(value);
    return JSON.stringify(value, null, 2);
  }

  return (
    <div className="grid min-w-0 content-start gap-1">
      <p className="text-xs text-muted-foreground">{title}</p>
      {/* Con foco para poder desplazar un valor largo con el teclado. */}
      <pre
        tabIndex={0}
        className="max-h-40 overflow-auto rounded bg-muted p-2 text-xs break-words whitespace-pre-wrap"
      >
        {text()}
      </pre>
    </div>
  );
}

function Change({ change }: { change: ConfigChange }) {
  const { t } = useTranslation();
  const id = useId();
  const both = change.kind === "changed";

  return (
    <div role="group" aria-labelledby={id} className="grid gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={id} className="text-sm font-medium break-all">
          {t(`config.review.entity.${change.entity}`)}{" "}
          <code className="font-mono">{change.code}</code>
        </h3>
        <StatusBadge tone={KIND_TONE[change.kind]}>
          {t(`config.review.kind.${change.kind}`)}
        </StatusBadge>
      </div>
      {change.fields.map(({ path, before, after }) => (
        <div key={path} className="grid gap-1">
          <p className="text-sm break-words">
            {FIELD_LABELS[path] ? t(FIELD_LABELS[path]) : path.split(".").join(" › ")}
          </p>
          <div className={both ? "grid gap-2 sm:grid-cols-2" : "grid"}>
            {change.kind !== "added" && (
              <Value title={t("config.review.before")} path={path} value={before} />
            )}
            {change.kind !== "removed" && (
              <Value title={t("config.review.after")} path={path} value={after} />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Lo que cambia, por elemento. */
export function ChangeList({ changes, empty }: { changes: ConfigChange[]; empty?: string }) {
  const { t } = useTranslation();
  if (changes.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty ?? t("config.review.noChanges")}</p>;
  }
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        {t("config.review.count", { count: changes.length })}
      </p>
      {changes.map((change, i) => (
        // El código puede repetirse (un tag en dos equipos).
        <Change key={`${change.entity}:${change.code}:${i}`} change={change} />
      ))}
    </div>
  );
}
