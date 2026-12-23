import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusTone } from "@/components/status-badge";
import type { EdgeCurrent } from "@/lib/api-client";
import { edgeConnected } from "@/lib/connectivity";

/**
 * Deriva el tono del conteo. Cero edges NO es una falla: es "todavia no se sabe" (la lista aun
 * no cargo, o el filtro no matchea nada), y pintarlo de rojo seria una alarma falsa.
 */
function toneFor(online: number, total: number): StatusTone {
  if (total === 0) return "neutral";
  if (online === total) return "ok";
  if (online === 0) return "bad";
  return "warn";
}

/**
 * Cuenta como en linea con la MISMA regla que el semaforo de cada fila (status y heartbeat de
 * 45 s): antes miraba solo el status, y un edge apagado hace semanas que quedo con "online"
 * congelado en la base se contaba como vivo mientras su fila se pintaba de caido.
 *
 * La pagina ya le pasa solo los edges activos (sin los retirados, ver lib/activity.ts).
 */
export function EdgesOnlineBadge({
  edges,
  nowMs = Date.now(),
}: {
  edges: EdgeCurrent[];
  nowMs?: number;
}): JSX.Element {
  const { t } = useTranslation();
  const online = edges.filter((e) => edgeConnected(e, nowMs)).length;
  return (
    <StatusBadge tone={toneFor(online, edges.length)} title={t("live.edgesOnline")}>
      {online}/{edges.length}
    </StatusBadge>
  );
}
