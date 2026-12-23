import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { activeSites } from "@/components/live/context-options";
import { notify } from "@/components/notifications";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fetchTagsCurrent } from "@/lib/api-client";
import { formatServerDateTime } from "@/lib/datetime";
import { backgroundUrl, createDiagram, fetchDiagrams } from "@/lib/diagrams-api";
import { useCan } from "@/lib/use-can";
import { useOperationalContextStore } from "@/store/context-store";
import { emptyDefinition } from "./diagram-model";

export function DiagramListPage() {
  const { t } = useTranslation();
  const canEdit = useCan("ifascada.diagrams.edit");
  const { data, isPending, isError } = useQuery({ queryKey: ["diagrams"], queryFn: fetchDiagrams });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold">{t("diagrams.title")}</h1>
        {canEdit && <NewDiagramDialog />}
      </div>
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          {t("diagrams.loadError")}
        </p>
      )}
      {!isPending && data?.length === 0 && (
        <div className="rounded-md border border-dashed p-10 text-center">
          <p className="font-semibold">{t("diagrams.empty")}</p>
          <p className="text-sm text-muted-foreground">{t("diagrams.emptyHint")}</p>
        </div>
      )}
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {data?.map((d) => (
          <li key={d.id}>
            <Link
              to="/diagrams/$diagramId"
              params={{ diagramId: String(d.id) }}
              className="block overflow-hidden rounded-md border hover:border-ring focus-visible:outline-2 focus-visible:outline-ring"
            >
              <div className="flex h-36 items-center justify-center border-b bg-white">
                {d.has_background && (
                  <img
                    src={backgroundUrl(d)}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-contain"
                  />
                )}
              </div>
              <div className="p-3">
                <p className="truncate font-semibold">{d.name}</p>
                <p className="text-xs text-muted-foreground">
                  {d.site_code} ·{" "}
                  {t("diagrams.updated", { when: formatServerDateTime(d.updated_at) })}
                </p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NewDiagramDialog() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const contextSite = useOperationalContextStore((s) => s.site);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [chosenSite, setChosenSite] = useState<string | null>(null);
  // Misma consulta que la barra de contexto: no hay un endpoint de sitios.
  const tags = useQuery({
    queryKey: ["all-sites-probe"],
    queryFn: () => fetchTagsCurrent(1000),
    enabled: open,
  });
  const sites = activeSites(tags.data ?? []);
  const site = chosenSite ?? (sites.includes(contextSite) ? contextSite : (sites[0] ?? ""));

  const create = useMutation({
    mutationKey: ["create-diagram"],
    mutationFn: () => createDiagram(site, name, emptyDefinition()),
    onSuccess: async (d) => {
      queryClient.setQueryData(["diagram", d.id], d);
      void queryClient.invalidateQueries({ queryKey: ["diagrams"] });
      notify.success("diagrams.created");
      await navigate({ to: "/diagrams/$diagramId", params: { diagramId: String(d.id) } });
    },
    onError: (e) => {
      notify.apiError(e, "diagrams.createFailed");
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus /> {t("diagrams.new")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("diagrams.new")}</DialogTitle>
            <DialogDescription>{t("diagrams.emptyHint")}</DialogDescription>
          </DialogHeader>
          <label className="block space-y-1 text-sm">
            <span>{t("diagrams.name")}</span>
            <Input
              value={name}
              maxLength={120}
              autoFocus
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t("diagrams.site")}</span>
            <select
              className="h-9 w-full rounded-md border border-input bg-background px-2"
              value={site}
              onChange={(e) => {
                setChosenSite(e.target.value);
              }}
            >
              {sites.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || !site || create.isPending}>
              {t("diagrams.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
