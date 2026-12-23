import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { StatusBadge } from "@/components/status-badge";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { configApi, readConfigError } from "@/lib/config-client";
import type { ConfigChange, ConfigVersion } from "@/lib/config-schemas";
import { formatServerDateTime } from "@/lib/datetime";
import { ChangeList } from "./change-list";
import { FailureNotice } from "./failure-notice";
import { ConfigSheet, PanelBody, PanelHeader } from "./panel-layout";
import {
  CommentField,
  ConfirmBox,
  InProgress,
  RestartButton,
  RestartWarning,
} from "./publish-parts";
import { treeKey } from "./tree-lookup";
import { useConfigWrite } from "./use-config-write";

/** A qué versión se vuelve y cuál era la vigente cuando la persona lo pidió. */
type Target = { version: number; expected: number };

function useRollbackTexts() {
  const { t } = useTranslation();
  return { other: t("config.versions.failed"), locked: t("config.versions.locked") };
}

/** Lo que recibe el edge y, aparte, lo que solo cambia en el central. */
function Changes({
  changes,
  catalogChanges,
}: {
  changes: ConfigChange[];
  catalogChanges: ConfigChange[] | null;
}) {
  const { t } = useTranslation();
  return (
    <>
      <ChangeList changes={changes} empty={t("config.versions.noEdgeChanges")} />
      {catalogChanges === null && (
        <p className="text-sm text-muted-foreground">{t("config.versions.noCatalog")}</p>
      )}
      {!!catalogChanges?.length && (
        <>
          <p className="text-sm font-medium">{t("config.versions.catalogChanges")}</p>
          <ChangeList changes={catalogChanges} />
        </>
      )}
    </>
  );
}

function RollbackConfirm({
  edge,
  target,
  online,
  onLocked,
  onCancel,
  onDone,
  onStale,
}: {
  edge: string;
  target: Target;
  online: boolean;
  onLocked: () => void;
  onCancel: () => void;
  onDone: () => void;
  onStale: (failure: unknown) => void;
}) {
  const { t } = useTranslation();
  const [comment, setComment] = useState("");
  const { busy, failure, write } = useConfigWrite(onLocked);
  const texts = useRollbackTexts();
  /** El borrador que la persona aceptó perder: si cambia, hay que aceptarlo de nuevo. */
  const [accepted, setAccepted] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["config", "rollback-preview", edge, target.version, target.expected],
    queryFn: () => configApi.rollbackPreview(edge, target.version),
    refetchOnMount: "always",
    gcTime: 0,
  });
  // Mientras se relee no vale lo anterior: puede faltar algo que se va a perder.
  const preview = query.isFetching && !busy ? undefined : query.data;
  const discards = !!preview?.discarded.length;
  const ready = !!preview && (!discards || accepted === preview.draft_hash);

  async function rollback() {
    if (!preview) return;
    const result = await write(async () => {
      try {
        return await configApi.rollback(edge, {
          version: target.version,
          expected_version: target.expected,
          draft_hash: preview.draft_hash,
          comment: comment.trim() || undefined,
        });
      } catch (error) {
        const code = readConfigError(error)?.code;
        if (code === "version_changed") onStale(error);
        if (code === "draft_changed") void query.refetch();
        throw error;
      }
    });
    if (result) onDone();
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onCancel()}>
      <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("config.versions.confirmTitle", { version: target.version })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              preview?.restores_draft === false
                ? "config.versions.confirmHelpNoDraft"
                : "config.versions.confirmHelp",
              { version: target.version }
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {query.isError && !query.isFetching && (
          <div role="alert" className="grid justify-items-start gap-2 text-sm text-destructive">
            <p>{t("config.versions.changesError")}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>
              {t("config.review.retry")}
            </Button>
          </div>
        )}
        {query.isFetching && !busy && (
          <p className="text-sm text-muted-foreground">{t("config.page.loading")}</p>
        )}
        {preview && discards && (
          <section className="grid gap-2 rounded-md border border-warning p-3">
            <h3 className="text-sm font-medium text-warning">{t("config.versions.discarded")}</h3>
            <ChangeList changes={preview.discarded} />
            <ConfirmBox
              checked={accepted === preview.draft_hash}
              onChange={(checked) => setAccepted(checked ? preview.draft_hash : null)}
              label={t("config.versions.acceptDiscard")}
            />
          </section>
        )}
        {preview && (
          <section className="grid gap-2">
            <h3 className="text-sm font-medium">{t("config.versions.willChange")}</h3>
            <Changes changes={preview.changes} catalogChanges={preview.catalog_changes} />
          </section>
        )}
        <RestartWarning online={online} />
        <CommentField value={comment} onChange={setComment} />
        <FailureNotice failure={failure} busy={busy} onUnlock={onLocked} texts={texts} />
        {busy && <InProgress text={t("config.versions.going", { version: target.version })} />}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("config.unlock.cancel")}</AlertDialogCancel>
          <RestartButton
            disabled={busy || !ready}
            onConfirm={() => void rollback()}
            label={t("config.versions.confirm")}
          />
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * La versión que se propone tras una que no se aplicó: la más nueva con otra configuración. Si la
 * vigente es una vuelta atrás, se mira desde antes de la versión a la que volvió: las posteriores
 * son las que ya se habían descartado.
 */
function previousVersion(versions: ConfigVersion[]): ConfigVersion | undefined {
  const [current] = versions;
  let origin: ConfigVersion | undefined = current;
  while (origin?.kind === "rollback") {
    const source: number | null = origin.source_version;
    origin = versions.find((version) => version.version === source);
  }
  return versions.find(
    (version) =>
      version.version < (origin?.version ?? 0) && version.config_hash !== current!.config_hash
  );
}

function VersionChanges({ edge, version, id }: { edge: string; version: number; id: string }) {
  const { t } = useTranslation();
  // Una versión guardada no cambia nunca.
  const query = useQuery({
    queryKey: ["config-version-changes", edge, version],
    queryFn: () => configApi.versionChanges(edge, version),
    staleTime: Infinity,
  });
  return (
    <div id={id} className="grid w-full gap-3 border-t pt-3">
      {query.isPending && (
        <p className="text-sm text-muted-foreground">{t("config.page.loading")}</p>
      )}
      {query.isError && (
        <p role="alert" className="text-sm text-destructive">
          {t("config.versions.changesError")}
        </p>
      )}
      {query.data && (
        <Changes changes={query.data.changes} catalogChanges={query.data.catalog_changes} />
      )}
    </div>
  );
}

function Version({
  edge,
  version,
  current,
  disabled,
  onRollback,
}: {
  edge: string;
  disabled: boolean;
  version: ConfigVersion;
  current: boolean;
  onRollback: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li className="grid justify-items-start gap-1 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{t("config.versions.name", { version: version.version })}</p>
        {current && <StatusBadge tone="ok">{t("config.versions.current")}</StatusBadge>}
      </div>
      <p>{t(`config.versions.kind.${version.kind}`, { version: version.source_version })}</p>
      <p className="text-muted-foreground">
        {version.author} ·{" "}
        <time dateTime={version.created_at}>{formatServerDateTime(version.created_at)}</time>
      </p>
      {version.comment && <p className="break-words whitespace-pre-wrap">{version.comment}</p>}
      <div className="flex flex-wrap gap-2">
        {/* La inicial no tiene con qué compararse. */}
        {version.kind !== "baseline" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => setOpen(!open)}
          >
            {t(open ? "config.versions.hideChanges" : "config.versions.showChanges", {
              version: version.version,
            })}
          </Button>
        )}
        {!current && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={onRollback}
          >
            {t("config.versions.rollbackTo", { version: version.version })}
          </Button>
        )}
      </div>
      {open && <VersionChanges edge={edge} version={version.version} id={id} />}
    </li>
  );
}

/** Historial de versiones publicadas, con la vuelta atrás. */
export function VersionsSheet({
  edge,
  offerPrevious,
  onLocked,
  onClose,
}: {
  edge: string;
  /** Abre de entrada la confirmación para volver a la versión anterior a la vigente. */
  offerPrevious: boolean;
  onLocked: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<Target | null>(null);
  const [offered, setOffered] = useState<"asked" | "none">();
  const [stale, setStale] = useState<unknown>(null);
  /** Cuándo se había leído la lista que el central dio por vieja. */
  const [outdated, setOutdated] = useState<number>();
  const texts = useRollbackTexts();
  const tree = useQuery({ queryKey: treeKey(edge), queryFn: () => configApi.getTree(edge) }).data;
  const query = useQuery({
    queryKey: ["config", "versions", edge],
    queryFn: () => configApi.versions(edge),
    refetchOnMount: "always",
  });
  const versions = query.data ?? [];
  const current = versions[0]?.version;
  const reloading = query.isFetching || outdated === query.dataUpdatedAt;

  const ask = (version: number) => {
    setStale(null);
    setTarget({ version, expected: current! });
  };
  // Solo con la lista recién leída, y una vez: al cancelar no vuelve a abrirse.
  if (offerPrevious && !offered && query.isFetchedAfterMount && query.isSuccess) {
    const previous = previousVersion(versions);
    setOffered(previous ? "asked" : "none");
    if (previous) ask(previous.version);
  }

  return (
    <ConfigSheet onClose={onClose}>
      <PanelHeader
        title={t("config.versions.title", { name: tree?.edge.name ?? edge })}
        description={t("config.versions.description")}
      />
      <PanelBody>
        <FailureNotice failure={stale} busy={false} onUnlock={onLocked} texts={texts} />
        {offered === "none" && (
          <p role="status" className="text-sm">
            {t("config.versions.noPrevious")}
          </p>
        )}
        {query.isPending && (
          <p className="text-sm text-muted-foreground">{t("config.page.loading")}</p>
        )}
        {query.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t("config.versions.loadError")}
          </p>
        )}
        <ul className="grid gap-3">
          {versions.map((version) => (
            <Version
              key={version.version}
              edge={edge}
              version={version}
              current={version.version === current}
              disabled={reloading}
              onRollback={() => ask(version.version)}
            />
          ))}
        </ul>
      </PanelBody>
      {target && (
        <RollbackConfirm
          edge={edge}
          target={target}
          online={tree?.edge.online ?? true}
          onLocked={onLocked}
          onCancel={() => setTarget(null)}
          onDone={onClose}
          onStale={(failure) => {
            setTarget(null);
            setStale(failure);
            setOutdated(query.dataUpdatedAt);
            void queryClient.invalidateQueries({ queryKey: ["config"] });
          }}
        />
      )}
    </ConfigSheet>
  );
}
