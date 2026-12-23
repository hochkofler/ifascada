import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { configApi, readConfigError } from "@/lib/config-client";
import type { ConfigErrorBody, ConfigIssue, EdgeTree } from "@/lib/config-schemas";
import { ChangeList } from "./change-list";
import { toDriverType } from "./connection-patch";
import { FailureNotice } from "./failure-notice";
import { CommentField, RestartButton, RestartWarning } from "./publish-parts";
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
  onOpenIssue,
}: {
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

/** Lo que el central contestó sobre una revisión concreta: no vale para otra. */
type Verdict = { hash: string; error: ConfigErrorBody };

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
  const boxId = useId();
  if (error?.code !== "confirm_drivers" && error?.code !== "unsupported_driver") return null;

  const params = {
    count: error.drivers?.length,
    drivers: (error.drivers ?? [])
      .map((driver) => t(`config.form.connection.drivers.${driver}`, { defaultValue: driver }))
      .join(", "),
  };
  if (error.code === "unsupported_driver") {
    return (
      <p className="text-sm font-medium text-destructive">
        {t("config.review.drivers.unsupported", params)}
      </p>
    );
  }
  return (
    <div role="alert" className="grid gap-2 text-sm">
      <p>{t("config.review.drivers.unknown", params)}</p>
      <div className="flex items-start gap-2">
        <Checkbox
          id={boxId}
          checked={confirmed}
          onCheckedChange={(checked) => onConfirm(checked === true)}
        />
        <label htmlFor={boxId}>{t("config.review.drivers.confirm", params)}</label>
      </div>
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

  const current = verdict && verdict.hash === review?.draft_hash ? verdict.error : undefined;
  const issues = current?.code === "invalid_draft" ? current.issues : review?.issues;
  const needsConfirm = current?.code === "confirm_drivers";
  const confirmed = needsConfirm && accepted === review?.draft_hash;
  const failed = readConfigError(failure)?.code;
  const canApply =
    !!review &&
    !query.isFetching &&
    !query.isError &&
    !busy &&
    review.changes.length > 0 &&
    !issues?.length &&
    current?.code !== "unsupported_driver" &&
    (!needsConfirm || confirmed);

  async function publish() {
    if (!review) return;
    const hash = review.draft_hash;
    const result = await write(async () => {
      try {
        return await configApi.publish(edge, {
          draft_hash: hash,
          comment: comment.trim() || undefined,
          confirm_drivers: confirmed,
        });
      } catch (error) {
        const body = readConfigError(error);
        if (
          body &&
          ["confirm_drivers", "unsupported_driver", "invalid_draft"].includes(body.code)
        ) {
          setVerdict({ hash, error: body });
        }
        if (body?.code === "draft_changed" || body?.code === "nothing_to_publish") {
          void query.refetch();
        }
        throw error;
      }
    });
    if (result) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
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

        <div className="grid min-h-0 content-start gap-4 overflow-y-auto">
          {query.isPending && (
            <p className="text-sm text-muted-foreground">{t("config.page.loading")}</p>
          )}
          {query.isError && (
            <div role="alert" className="grid justify-items-start gap-2 text-sm text-destructive">
              <p>{t("config.review.loadError")}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => query.refetch()}>
                {t("config.review.retry")}
              </Button>
            </div>
          )}
          {review && (
            <>
              <IssueList issues={issues ?? []} tree={tree} onOpenIssue={onOpenIssue} />
              <ChangeList changes={review.changes} />
              <CommentField value={comment} onChange={setComment} />
            </>
          )}
        </div>

        {/* Fuera del área con desplazamiento: los avisos quedan a la vista junto al botón. */}
        <div className="grid max-h-[40vh] gap-3 overflow-y-auto">
          <RestartWarning online={tree?.edge.online ?? true} />
          {failed === "draft_changed" && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {t("config.review.draftChanged")}
            </p>
          )}
          <DriverNotice
            error={current}
            confirmed={confirmed}
            onConfirm={(checked) => setAccepted(checked ? review?.draft_hash : undefined)}
          />
          {failed !== "draft_changed" && failed !== "confirm_drivers" && (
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
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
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
