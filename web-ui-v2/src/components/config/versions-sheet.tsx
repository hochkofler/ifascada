import { useState } from "react";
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
import type { ConfigVersion } from "@/lib/config-schemas";
import { formatServerDateTime } from "@/lib/datetime";
import { FailureNotice } from "./failure-notice";
import { ConfigSheet, PanelBody, PanelHeader } from "./panel-layout";
import { CommentField, InProgress, RestartButton, RestartWarning } from "./publish-parts";
import { treeKey } from "./tree-lookup";
import { useConfigWrite } from "./use-config-write";

/** A qué versión se vuelve y cuál era la vigente cuando la persona lo pidió. */
type Target = { version: number; expected: number };

function useRollbackTexts() {
  const { t } = useTranslation();
  return { other: t("config.versions.failed"), locked: t("config.versions.locked") };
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

  async function rollback() {
    const result = await write(async () => {
      try {
        return await configApi.rollback(edge, {
          version: target.version,
          expected_version: target.expected,
          comment: comment.trim() || undefined,
        });
      } catch (error) {
        if (readConfigError(error)?.code === "version_changed") onStale(error);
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
            {t("config.versions.confirmHelp", { version: target.version })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <RestartWarning online={online} />
        <CommentField value={comment} onChange={setComment} />
        <FailureNotice failure={failure} busy={busy} onUnlock={onLocked} texts={texts} />
        {busy && <InProgress text={t("config.versions.going", { version: target.version })} />}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("config.unlock.cancel")}</AlertDialogCancel>
          <RestartButton
            disabled={busy}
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

function Version({
  version,
  current,
  disabled,
  onRollback,
}: {
  disabled: boolean;
  version: ConfigVersion;
  current: boolean;
  onRollback: () => void;
}) {
  const { t } = useTranslation();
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
      {!current && (
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onRollback}>
          {t("config.versions.rollbackTo", { version: version.version })}
        </Button>
      )}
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
