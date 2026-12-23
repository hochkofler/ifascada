import { useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Maximize2, Minimize2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { backgroundUrl, fetchDiagram, fetchDiagrams, type Diagram } from "@/lib/diagrams-api";
import { useCan } from "@/lib/use-can";
import { cn } from "@/lib/utils";
import { DeleteDiagramButton } from "./delete-diagram-button";
import { DiagramCanvas } from "./diagram-canvas";
import { DiagramEditor } from "./diagram-editor";
import type { DiagramElement } from "./diagram-model";
import { DiagramSummaryBar } from "./diagram-summary-bar";
import { ElementDetailSheet } from "./element-detail-sheet";
import { useDiagramData } from "./use-diagram-data";

/** Un monitor de pared puede quedar abierto semanas: los cambios al plano tienen que llegarle. */
const DIAGRAM_POLL_MS = 30_000;

export function DiagramPage({ id }: { id: number }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ["diagram", id],
    queryFn: () => fetchDiagram(id),
    refetchInterval: DIAGRAM_POLL_MS,
  });
  if (query.data) return <DiagramView diagram={query.data} />;
  return (
    <div className="space-y-3">
      {query.isError && <p role="alert">{t("diagrams.notFound")}</p>}
      <Button asChild variant="outline" size="sm">
        <Link to="/diagrams">
          <ArrowLeft /> {t("diagrams.back")}
        </Link>
      </Button>
    </div>
  );
}

function useFullscreen(): [boolean, () => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => {
      setOn(document.fullscreenElement !== null);
    };
    document.addEventListener("fullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
    };
  }, []);
  // La pagina entera y no este div: los paneles se montan en <body> y quedarian tapados.
  const toggle = () => {
    void (on ? document.exitFullscreen() : document.documentElement.requestFullscreen());
  };
  return [on, toggle];
}

function DiagramView({ diagram }: { diagram: Diagram }) {
  const { t } = useTranslation();
  const canEdit = useCan("ifascada.diagrams.edit");
  // Copia tomada al entrar a editar: el sondeo no debe cambiarle la base al editor.
  const [editing, setEditing] = useState<Diagram | null>(null);
  const [opened, setOpened] = useState<DiagramElement | null>(null);
  const [fullscreen, toggleFullscreen] = useFullscreen();
  const { tags, read, nowMs, ready, failing } = useDiagramData(diagram.site_code);
  const { definition } = diagram;

  return (
    <div
      className={cn(
        "flex h-[calc(100dvh-7rem)] min-h-96 flex-col gap-3",
        fullscreen && "fixed inset-0 z-40 h-dvh bg-background p-3"
      )}
    >
      {failing && (
        <p
          role="alert"
          className="rounded-md bg-destructive px-3 py-2 text-sm font-semibold text-background"
        >
          {t("diagrams.tagsError")}
        </p>
      )}
      {editing ? (
        <DiagramEditor
          key={editing.id}
          diagram={editing}
          tags={tags}
          read={read}
          nowMs={nowMs}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            {!fullscreen && (
              <Button asChild variant="ghost" size="icon-sm">
                <Link to="/diagrams" aria-label={t("diagrams.back")} title={t("diagrams.back")}>
                  <ArrowLeft />
                </Link>
              </Button>
            )}
            <DiagramSwitcher diagram={diagram} />
            {ready && <DiagramSummaryBar definition={definition} read={read} />}
            <div className="ml-auto flex gap-2">
              {canEdit && !fullscreen && (
                <>
                  <DeleteDiagramButton diagram={diagram} />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditing(diagram);
                    }}
                  >
                    <Pencil /> {t("diagrams.edit")}
                  </Button>
                </>
              )}
              <Button variant="outline" size="sm" onClick={toggleFullscreen}>
                {fullscreen ? <Minimize2 /> : <Maximize2 />}
                {t(fullscreen ? "diagrams.exitFullscreen" : "diagrams.fullscreen")}
              </Button>
            </div>
          </div>
          {definition.elements.length === 0 && !diagram.has_background && (
            <p className="text-sm text-muted-foreground">{t("diagrams.emptyCanvas")}</p>
          )}
          <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
            {ready && (
              <DiagramCanvas
                definition={definition}
                background={diagram.has_background ? backgroundUrl(diagram) : null}
                read={read}
                nowMs={nowMs}
                onOpen={setOpened}
              />
            )}
          </div>
        </>
      )}
      {opened && !editing && (
        <ElementDetailSheet
          site={diagram.site_code}
          element={opened}
          read={read}
          onClose={() => {
            setOpened(null);
          }}
        />
      )}
    </div>
  );
}

function DiagramSwitcher({ diagram }: { diagram: Diagram }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data } = useQuery({ queryKey: ["diagrams"], queryFn: fetchDiagrams });
  const options = data?.some((d) => d.id === diagram.id) ? data : [diagram];
  return (
    <select
      aria-label={t("diagrams.title")}
      className="h-9 max-w-72 rounded-md border border-input bg-background px-2 font-semibold"
      value={diagram.id}
      onChange={(e) => {
        void navigate({ to: "/diagrams/$diagramId", params: { diagramId: e.target.value } });
      }}
    >
      {options.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name} ({d.site_code})
        </option>
      ))}
    </select>
  );
}
