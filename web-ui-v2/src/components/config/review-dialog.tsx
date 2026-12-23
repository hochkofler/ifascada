import { useRef, useState } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { configApi, readConfigError } from "@/lib/config-client";
import type { ConfigErrorBody, ConfigIssue, ConfigReview, EdgeTree } from "@/lib/config-schemas";
import { ChangeList } from "./change-list";
import { toDriverType } from "./connection-patch";
import { FailureNotice } from "./failure-notice";
import {
  CommentField,
  ConfirmBox,
  InProgress,
  RestartButton,
  RestartWarning,
} from "./publish-parts";
import { findNode, treeKey, type NodeRef } from "./tree-lookup";
import { useConfigWrite } from "./use-config-write";

/** El elemento de un aviso, si tiene un panel donde corregirlo. */
function issueNode(tree: EdgeTree, { entity, code }: ConfigIssue): NodeRef | null {
  if (entity !== "connection" && entity !== "device" && entity !== "tag") return null;
  const found = findNode(tree, { entity, code });
  if (!found || !found.connection.editable || !toDriverType(found.connection.driver_type)) {
    return null;
  }
  return { edge: tree.edge.edge_code, entity, code };
}

function IssueList({
  issues,
  tree,
  busy,
  onOpenIssue,
}: {
  busy: boolean;
  issues: ConfigIssue[];
  tree: EdgeTree | undefined;
  onOpenIssue: (node: NodeRef) => void;
}) {
  const { t } = useTranslation();
  if (issues.length === 0) return null;

  return (
    <section className="grid gap-2 rounded-md border border-destructive/40 p-3">
      <p className="text-sm font-medium text-destructive">{t("config.review.issues")}</p>
      <ul className="grid gap-2">
        {issues.map((issue, i) => {
          const node = tree && issueNode(tree, issue);
          return (
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0 break-words">
                {t(`config.review.entity.${issue.entity}`, { defaultValue: issue.entity })}{" "}
                <code className="font-mono">{issue.code}</code>: {issue.message}
              </span>
              {node && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={t("config.review.openNamed", { code: issue.code })}
                  disabled={busy}
                  onClick={() => onOpenIssue(node)}
                >
                  {t("config.review.open")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Identifica lo que la persona leyó. El hash no alcanza: volver atrás cambia la versión con la que
 * se compara, pero no el borrador.
 */
const revisionOf = (review: ConfigReview) => `${review.base_version}/${review.draft_hash}`;

/** Lo que el central contestó sobre una revisión concreta: no vale para otra. */
type Verdict = { revision: string; error: ConfigErrorBody };

/** El driver que el agente del edge quizá no tenga (se confirma) o no tiene (no se publica). */
function DriverNotice({
  error,
  confirmed,
  onConfirm,
}: {
  error: ConfigErrorBody | undefined;
  confirmed: boolean;
  onConfirm: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  if (error?.code !== "confirm_drivers" && error?.code !== "unsupported_driver") return null;

  const names = error.drivers ?? [];
  const params = {
    count: names.length,
    drivers: names
      .map((driver) => t(`config.form.connection.drivers.${driver}`, { defaultValue: driver }))
      .join(", "),
  };
  // Sin la lista se dice lo mismo sin nombrarlos.
  const text = (key: "unsupported" | "unknown" | "confirm") =>
    t(`config.review.drivers.${names.length ? key : `${key}Unnamed`}`, params);

  if (error.code === "unsupported_driver") {
    return <p className="text-sm font-medium text-destructive">{text("unsupported")}</p>;
  }
  return (
    <div role="alert" className="grid gap-2 text-sm">
      <p>{text("unknown")}</p>
      <ConfirmBox checked={confirmed} onChange={onConfirm} label={text("confirm")} />
    </div>
  );
}

/** Conexiones que no informarían lo que pesa la balanza. No es un error, pero hay que confirmarlo. */
function SimulatedNotice({
  codes,
  confirmed,
  onConfirm,
}: {
  codes: string[];
  confirmed: boolean;
  onConfirm: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  if (codes.length === 0) return null;
  const params = { count: codes.length, codes: codes.join(", ") };
  return (
    <div role="alert" className="grid gap-2 rounded-md border border-destructive p-3">
      <p className="text-sm font-medium break-words text-destructive">
        {t("config.review.simulated.warning", params)}
      </p>
      <ConfirmBox
        checked={confirmed}
        onChange={onConfirm}
        label={t("config.review.simulated.confirm", params)}
      />
    </div>
  );
}

/** El borrador o la versión vigente cambió: hay que volver a leerlo antes de aplicar. */
function RedraftNotice({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="grid gap-2">
      <p className="text-sm font-medium text-destructive">{t("config.review.draftChanged")}</p>
      <ConfirmBox checked={checked} onChange={onChange} label={t("config.review.reread")} />
    </div>
  );
}

function LoadState({ query }: { query: UseQueryResult<ConfigReview> }) {
  const { t } = useTranslation();
  if (query.isPending)
    return <p className="text-sm text-muted-foreground">{t("config.page.loading")}</p>;
  if (!query.isError) return null;
  return (
    <div role="alert" className="grid justify-items-start gap-2 text-sm text-destructive">
      <p>{t("config.review.loadError")}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => query.refetch()}>
        {t("config.review.retry")}
      </Button>
    </div>
  );
}

/** Muestra lo que cambia y publica exactamente lo revisado. */
export function ReviewDialog({
  edge,
  onOpenIssue,
  onLocked,
  onClose,
}: {
  edge: string;
  onOpenIssue: (node: NodeRef) => void;
  onLocked: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [comment, setComment] = useState("");
  const [verdict, setVerdict] = useState<Verdict>();
  const [accepted, setAccepted] = useState<string>();
  const [simulation, setSimulation] = useState<string>();
  /** Tras `draft_changed` o `version_changed` hay que marcar que se leyó la revisión nueva. */
  const [redraft, setRedraft] = useState(false);
  const [rechecked, setRechecked] = useState<string>();
  const content = useRef<HTMLDivElement>(null);
  const { busy, failure, write } = useConfigWrite(onLocked);
  const tree = useQuery({ queryKey: treeKey(edge), queryFn: () => configApi.getTree(edge) }).data;
  // Fuera de ["config"] y sin refrescos solos: lo que se lee no puede cambiar bajo el botón.
  const query = useQuery({
    queryKey: ["config-review", edge],
    queryFn: () => configApi.review(edge),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const review = query.data;
  const revision = review && revisionOf(review);

  const current = verdict && verdict.revision === revision ? verdict.error : undefined;
  const issues = current?.code === "invalid_draft" ? current.issues : review?.issues;
  const needsConfirm = current?.code === "confirm_drivers";
  const confirmed = needsConfirm && accepted === revision;
  const simulated = review?.simulated ?? [];
  const simulationAccepted = simulation !== undefined && simulation === revision;
  const failed = readConfigError(failure)?.code;
  const reread = redraft && rechecked !== undefined && rechecked === revision;
  const canApply =
    !!review &&
    !query.isFetching &&
    !query.isError &&
    !busy &&
    review.changes.length > 0 &&
    !issues?.length &&
    current?.code !== "unsupported_driver" &&
    (!needsConfirm || confirmed) &&
    (!simulated.length || simulationAccepted) &&
    (!redraft || reread);

  async function publish() {
    if (!review || !revision) return;
    const result = await write(async () => {
      try {
        return await configApi.publish(edge, {
          draft_hash: review.draft_hash,
          base_version: review.base_version,
          comment: comment.trim() || undefined,
          confirm_drivers: confirmed,
        });
      } catch (error) {
        // El motivo aparece arriba de todo, y quien escribía el comentario está abajo.
        if (content.current) content.current.scrollTop = 0;
        const body = readConfigError(error);
        const changed = body?.code === "draft_changed" || body?.code === "version_changed";
        if (
          body &&
          ["confirm_drivers", "unsupported_driver", "invalid_draft"].includes(body.code)
        ) {
          setVerdict({ revision, error: body });
        }
        if (changed) {
          setRedraft(true);
          setRechecked(undefined);
        }
        if (changed || body?.code === "nothing_to_publish") void query.refetch();
        throw error;
      }
    });
    if (result) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[90vh] flex-col sm:max-w-2xl"
        onInteractOutside={(event) => event.preventDefault()}
        // El foco va al diálogo: una tecla repetida no debe llegar a «Aplicar».
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("config.review.title", { name: tree?.edge.name ?? edge })}</DialogTitle>
          <DialogDescription>{t("config.review.description")}</DialogDescription>
        </DialogHeader>

        {/* Un solo desplazamiento, con los avisos primero: a la vista al abrir en cualquier alto. */}
        <div ref={content} className="-m-1 grid min-h-0 content-start gap-4 overflow-y-auto p-1">
          <LoadState query={query} />
          {redraft && (
            <RedraftNotice
              checked={reread}
              onChange={(checked) => setRechecked(checked ? revision : undefined)}
            />
          )}
          <SimulatedNotice
            codes={simulated}
            confirmed={simulationAccepted}
            onConfirm={(checked) => setSimulation(checked ? revision : undefined)}
          />
          <DriverNotice
            error={current}
            confirmed={confirmed}
            onConfirm={(checked) => setAccepted(checked ? revision : undefined)}
          />
          {!["draft_changed", "version_changed", "confirm_drivers"].includes(failed ?? "") && (
            <FailureNotice
              failure={failure}
              busy={busy}
              onUnlock={onLocked}
              texts={{
                other: t("config.review.failed"),
                locked: t("config.review.locked"),
              }}
            />
          )}
          <RestartWarning online={tree?.edge.online ?? true} />
          {review && (
            <>
              <IssueList issues={issues ?? []} tree={tree} busy={busy} onOpenIssue={onOpenIssue} />
              <ChangeList changes={review.changes} />
              <CommentField value={comment} onChange={setComment} />
            </>
          )}
        </div>

        {busy && <InProgress text={t("config.review.applying")} />}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t("config.unlock.cancel")}
          </Button>
          <RestartButton
            disabled={!canApply}
            onConfirm={() => void publish()}
            label={t("config.review.apply")}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
