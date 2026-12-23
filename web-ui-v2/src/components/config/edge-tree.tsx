import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusTone } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatAge } from "@/lib/activity";
import type { ConnectionNode, DeviceNode, EdgeTree, TagNode } from "@/lib/config-schemas";
import { parseValueWithUnit } from "@/lib/value-formatting";
import { useConfigSession } from "@/store/config-session";
import { toDriverType } from "./connection-patch";
import { connectionStatus, tagStatus, type NodeStatus } from "./config-status";
import type { NodeRef } from "./tree-lookup";

const LAMP_TONE: Record<NodeStatus["lamp"], StatusTone> = {
  good: "ok",
  warn: "warn",
  bad: "bad",
  off: "neutral",
};

/**
 * Botón de escritura. Sin sesión pide desbloquear; con sesión ejecuta `run`, y si todavía no hay
 * a dónde ir queda deshabilitado.
 */
export function ActionButton({
  run,
  onLocked,
  children,
  variant = "outline",
  label,
}: {
  run: (() => void) | undefined;
  onLocked: () => void;
  children: ReactNode;
  variant?: "default" | "outline" | "ghost";
  label?: string;
}) {
  const locked = useConfigSession((s) => s.key === null);

  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      aria-label={label}
      disabled={!locked && !run}
      onClick={locked ? onLocked : run}
    >
      {children}
    </Button>
  );
}

type Writes = {
  edit: ((node: NodeRef) => void) | undefined;
  addTag: ((device: NodeRef) => void) | undefined;
  onLocked: () => void;
};

type Context = {
  edge: string;
  online: boolean;
  nowMs: number;
  /** `undefined` en los nodos de solo lectura (sin conexión o con driver no soportado). */
  writes: Writes | undefined;
  /**
   * Clave del aviso cuando la conexión o el equipo de arriba están desactivados. Central no
   * propaga `enabled` a los hijos, así que llegan como activos.
   */
  disabledBy?: "config.status.disabledByConnection" | "config.status.disabledByDevice";
};

function EditButton({
  context,
  entity,
  code,
  name,
}: {
  context: Context;
  entity: NodeRef["entity"];
  code: string;
  name: string;
}) {
  const { t } = useTranslation();
  const { writes, edge } = context;
  if (!writes) return null;
  const { edit, onLocked } = writes;

  return (
    <ActionButton
      variant="ghost"
      label={t("config.actions.editNamed", { name })}
      onLocked={onLocked}
      run={edit && (() => edit({ edge, entity, code }))}
    >
      {t("config.actions.edit")}
    </ActionButton>
  );
}

function AddTagButton({ context, device }: { context: Context; device: DeviceNode }) {
  const { t } = useTranslation();
  const { writes, edge } = context;
  if (!writes) return null;
  const { addTag, onLocked } = writes;

  return (
    <ActionButton
      variant="ghost"
      label={t("config.actions.addTagTo", { name: device.name })}
      onLocked={onLocked}
      run={addTag && (() => addTag({ edge, entity: "device", code: device.code }))}
    >
      {t("config.actions.addTag")}
    </ActionButton>
  );
}

function Toggle({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="inline-flex items-center gap-1 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {open ? (
        <ChevronDown aria-hidden="true" className="size-4 shrink-0" />
      ) : (
        <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
      )}
      {children}
    </button>
  );
}

function StatusLabel({ status }: { status: NodeStatus }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StatusBadge tone={LAMP_TONE[status.lamp]} className="shrink text-left whitespace-normal">
        {t(status.labelKey)}
      </StatusBadge>
      {status.detail && <span className="text-xs break-words">{status.detail}</span>}
    </span>
  );
}

/** Equipos y conexiones no tienen estado propio; solo se marca lo que no está corriendo. */
function CatalogFlag({ node, context }: { node: DeviceNode; context: Context }) {
  if (!node.enabled) {
    return <StatusLabel status={{ lamp: "off", labelKey: "config.status.deviceDisabled" }} />;
  }
  if (context.disabledBy) {
    return <StatusLabel status={{ lamp: "off", labelKey: context.disabledBy }} />;
  }
  if (!node.in_published) {
    return <StatusLabel status={{ lamp: "warn", labelKey: "config.status.notApplied" }} />;
  }
  return null;
}

function formatValue(value: unknown, language: string, yes: string, no: string): string {
  if (typeof value === "number") {
    return new Intl.NumberFormat(language, { maximumFractionDigits: 3 }).format(value);
  }
  if (typeof value === "boolean") return value ? yes : no;
  if (typeof value === "string") return value;
  return value === null || value === undefined ? "—" : JSON.stringify(value);
}

function TagRow({ tag, context }: { tag: TagNode; context: Context }) {
  const { t, i18n } = useTranslation();
  const status: NodeStatus =
    context.disabledBy && tag.enabled
      ? { lamp: "off", labelKey: context.disabledBy }
      : tagStatus(tag, context.online);
  // Solo una lectura vigente muestra valor y hora: lo demás sería un dato viejo.
  const reading = status.labelKey.startsWith("status.quality.");
  // Una balanza ya manda la unidad en el valor: «12.5 g».
  const unit = parseValueWithUnit(tag.value)?.unit ? null : tag.unit;

  return (
    <TableRow>
      <TableCell className="font-medium">{tag.name}</TableCell>
      <TableCell className="font-mono text-xs break-all whitespace-normal">{tag.source}</TableCell>
      <TableCell className="tabular-nums">
        {reading && tag.ts !== null ? (
          <>
            <span className="block">
              {formatValue(tag.value, i18n.language, t("config.tree.yes"), t("config.tree.no"))}
              {unit && ` ${unit}`}
            </span>
            <time dateTime={tag.ts} className="block text-xs text-muted-foreground">
              {new Date(tag.ts).toLocaleString(i18n.language)} (
              {formatAge(t, tag.ts, context.nowMs)})
            </time>
          </>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell className="whitespace-normal">
        <StatusLabel status={status} />
      </TableCell>
      <TableCell className="text-right">
        <EditButton context={context} entity="tag" code={tag.code} name={tag.name} />
      </TableCell>
    </TableRow>
  );
}

function DeviceBlock({ device, context }: { device: DeviceNode; context: Context }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  // La causa que manda es la de más arriba.
  const forTags: Context = device.enabled
    ? context
    : { ...context, disabledBy: context.disabledBy ?? "config.status.disabledByDevice" };

  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Toggle open={open} onToggle={() => setOpen(!open)}>
          <span className="text-sm font-medium">{device.name}</span>
        </Toggle>
        <CatalogFlag node={device} context={context} />
        <EditButton context={context} entity="device" code={device.code} name={device.name} />
        <AddTagButton context={context} device={device} />
      </div>
      {open &&
        (device.tags.length === 0 ? (
          <p className="pl-5 text-sm text-muted-foreground">{t("config.tree.noTags")}</p>
        ) : (
          <Table aria-label={t("config.tree.tagsOf", { name: device.name })}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("config.tree.tag")}</TableHead>
                <TableHead>{t("config.tree.address")}</TableHead>
                <TableHead>{t("config.tree.value")}</TableHead>
                <TableHead>{t("config.tree.status")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("config.actions.edit")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {device.tags.map((tag) => (
                <TagRow key={tag.code} tag={tag} context={forTags} />
              ))}
            </TableBody>
          </Table>
        ))}
    </li>
  );
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** IP o puerto serie, donde sea que la configuración lo tenga. */
function connectionAddress(metadata: Record<string, unknown>): string | undefined {
  const transport = record(metadata.transport);
  const found = [
    transport.host,
    metadata.host,
    record(transport.serial).port,
    record(metadata.serial).port,
  ].find((value) => typeof value === "string" && value !== "");
  return found as string | undefined;
}

/** Como el agente: solo SerialAscii tiene modo simulado. */
function isSimulated(node: ConnectionNode): boolean {
  const mock = record(record(node.metadata_json.transport).mock);
  return toDriverType(node.driver_type) === "SerialAscii" && mock.enabled === true;
}

function ConnectionBlock({ node, context }: { node: ConnectionNode; context: Context }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const address = connectionAddress(node.metadata_json);
  const forDevices: Context = {
    ...context,
    writes: node.editable ? context.writes : undefined,
    disabledBy: node.enabled ? undefined : "config.status.disabledByConnection",
  };

  return (
    <li className="flex flex-col gap-2 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Toggle open={open} onToggle={() => setOpen(!open)}>
          <span className="font-semibold">{node.name}</span>
        </Toggle>
        <span className="text-sm text-muted-foreground">
          {node.driver_type}
          {address && ` · ${address}`}
        </span>
        <StatusLabel status={connectionStatus(node, context.online)} />
        {isSimulated(node) && <StatusBadge tone="bad">{t("config.tree.simulated")}</StatusBadge>}
        {node.editable ? (
          <EditButton context={context} entity="connection" code={node.code} name={node.name} />
        ) : (
          <span className="text-xs text-muted-foreground">{t("config.tree.readOnly")}</span>
        )}
      </div>
      {open &&
        (node.devices.length === 0 ? (
          <p className="pl-5 text-sm text-muted-foreground">{t("config.tree.noDevices")}</p>
        ) : (
          <ul className="flex flex-col gap-3 pl-3">
            {node.devices.map((device) => (
              <DeviceBlock key={device.code} device={device} context={forDevices} />
            ))}
          </ul>
        ))}
    </li>
  );
}

/** Árbol técnico conexión → equipo → tag de un edge. */
export function EdgeTreeView({
  tree,
  nowMs,
  writes,
}: {
  tree: EdgeTree;
  nowMs: number;
  writes: Writes;
}) {
  const { t } = useTranslation();
  const context: Context = {
    edge: tree.edge.edge_code,
    online: tree.edge.online,
    nowMs,
    writes,
  };
  const readOnly: Context = { ...context, writes: undefined };

  return (
    <div className="flex flex-col gap-3">
      {tree.connections.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("config.tree.noConnections")}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {tree.connections.map((node) => (
            <ConnectionBlock key={node.code} node={node} context={context} />
          ))}
        </ul>
      )}
      {tree.orphan_devices.length > 0 && (
        <section className="flex flex-col gap-2 rounded-lg border border-dashed p-3">
          <h3 className="text-sm font-semibold">{t("config.tree.orphans")}</h3>
          <ul className="flex flex-col gap-3">
            {tree.orphan_devices.map((device) => (
              <DeviceBlock key={device.code} device={device} context={readOnly} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
