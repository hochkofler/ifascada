import { useReducer, useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ImagePlus, Undo2 } from "lucide-react";
import { notify } from "@/components/notifications";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createId } from "@/lib/browser";
import type { TagCurrent } from "@/lib/api-client";
import {
  BACKGROUND_TYPES,
  backgroundUrl,
  setBackground,
  updateDiagram,
  type Diagram,
} from "@/lib/diagrams-api";
import { deviceOptions, sensorPatch, type DeviceOption } from "./catalog-options";
import { DiagramCanvas } from "./diagram-canvas";
import type { DiagramDefinition, TagRef } from "./diagram-model";
import { editorReducer, initEditor, type EditorAction } from "./editor-state";
import { ElementInspector } from "./element-inspector";
import { ELEMENT_KINDS, newElement } from "./element-registry";
import type { TagReading } from "./tag-state";
import { useBackgroundDraft } from "./use-background-draft";

/** Edicion de un plano sobre un borrador local; el central se entera recien al guardar. */
export function DiagramEditor({
  diagram,
  tags,
  read,
  nowMs,
  onClose,
}: {
  /** Plano tal como estaba al entrar a editar. */
  diagram: Diagram;
  tags: TagCurrent[];
  read: (ref: TagRef) => TagReading;
  nowMs: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Avanza si se guardo la definicion y fallo la imagen: reintentar no debe dar conflicto.
  const [base, setBase] = useState(diagram);
  const [name, setName] = useState(diagram.name);
  const [state, dispatch] = useReducer(editorReducer, diagram.definition, initEditor);
  const { definition, selectedId } = state;
  const background = useBackgroundDraft();
  const dirty = background.draft !== null || name !== base.name || definition !== base.definition;

  const save = useMutation({
    mutationKey: ["save-diagram"],
    mutationFn: async () => {
      const saved = await updateDiagram(base.id, { name, definition, version: base.version });
      setBase({ ...saved, definition });
      return background.draft
        ? setBackground(saved.id, saved.version, background.draft.file)
        : saved;
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(["diagram", saved.id], saved);
      void queryClient.invalidateQueries({ queryKey: ["diagrams"] });
      notify.success("diagrams.saved");
      onClose();
    },
    onError: (e) => {
      notify.apiError(e, "diagrams.saveFailed");
      // Si fue un conflicto, al salir hay que ver (y volver a editar) la version vigente.
      void queryClient.invalidateQueries({ queryKey: ["diagram", base.id] });
    },
  });

  useBlocker({
    // Solo al cambiar de pagina: la sincronizacion del contexto reescribe la URL sin salir.
    shouldBlockFn: ({ current, next }) =>
      dirty && current.pathname !== next.pathname && !window.confirm(t("diagrams.leaveConfirm")),
    enableBeforeUnload: dirty,
  });

  const image = background.draft
    ? background.draft.url
    : base.has_background
      ? backgroundUrl(base)
      : null;
  const devices = deviceOptions(tags, nowMs);
  const selected = definition.elements.find((e) => e.id === selectedId);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3"
      onKeyDown={(e) => {
        const typing = e.target instanceof HTMLInputElement;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !typing) {
          e.preventDefault();
          dispatch({ type: "undo" });
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-56"
          aria-label={t("diagrams.name")}
          value={name}
          maxLength={120}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        {/* A la izquierda: los avisos de error son fijos y tapan la esquina derecha. */}
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={save.isPending}
            onClick={() => {
              if (!dirty || window.confirm(t("diagrams.leaveConfirm"))) onClose();
            }}
          >
            {t("diagrams.cancel")}
          </Button>
          <Button
            size="sm"
            disabled={!dirty || !name.trim() || save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            {t("diagrams.save")}
          </Button>
        </div>
        <AddElements devices={devices} definition={definition} dispatch={dispatch} />
        <Button
          variant="outline"
          size="sm"
          disabled={state.past.length === 0}
          onClick={() => {
            dispatch({ type: "undo" });
          }}
        >
          <Undo2 /> {t("diagrams.editor.undo")}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <div className="min-h-80 min-w-0 flex-1 overflow-hidden rounded-md border">
          <DiagramCanvas
            definition={definition}
            background={image}
            read={read}
            nowMs={nowMs}
            editing={{ selectedId, dispatch }}
          />
        </div>
        <aside className="w-full shrink-0 space-y-6 overflow-y-auto rounded-md border p-3 lg:w-72">
          {selected ? (
            <ElementInspector
              key={selected.id}
              element={selected}
              devices={devices}
              dispatch={dispatch}
            />
          ) : (
            <p className="text-sm text-muted-foreground">{t("diagrams.editor.nothingSelected")}</p>
          )}
          <BackgroundControls
            hasImage={image !== null}
            opacity={definition.backgroundOpacity}
            onOpacity={(v) => {
              dispatch({ type: "canvas", patch: { backgroundOpacity: v }, key: "opacity" });
            }}
            onRemove={background.remove}
            onChoose={(file) => {
              void background.choose(file).then((height) => {
                if (height === null) notify.warning("diagrams.editor.badImage");
                else if (height !== definition.height) {
                  dispatch({ type: "canvas", patch: { height }, key: createId() });
                }
              });
            }}
          />
        </aside>
      </div>
    </div>
  );
}

function AddElements({
  devices,
  definition,
  dispatch,
}: {
  devices: DeviceOption[];
  definition: DiagramDefinition;
  dispatch: (action: EditorAction) => void;
}) {
  const { t } = useTranslation();
  // Los equipos que ya tienen tarjeta salen de la lista: asi se ve cuales faltan ubicar.
  const placed = new Set(
    definition.elements
      .filter((e) => e.type === "sensor")
      .flatMap((e) => e.tags.map((r) => `${r.edge}|${r.device}`))
  );
  return (
    <>
      <select
        aria-label={t("diagrams.editor.addDevice")}
        className="h-8 max-w-60 rounded-md border border-input bg-background px-2 text-sm"
        value=""
        onChange={(e) => {
          const option = devices.find((d) => d.key === e.target.value);
          if (!option) return;
          const patch = sensorPatch(option, ELEMENT_KINDS.sensor.maxTags);
          dispatch({ type: "add", element: newElement("sensor", definition, patch) });
        }}
      >
        <option value="">{t("diagrams.editor.addDevice")}</option>
        {devices
          .filter((d) => !placed.has(d.key))
          .map((d) => (
            <option key={d.key} value={d.key}>
              {d.device} ({d.edge})
            </option>
          ))}
      </select>
      {Object.entries(ELEMENT_KINDS)
        .filter(([type]) => type !== "sensor")
        .map(([type, kind]) => (
          <Button
            key={type}
            variant="outline"
            size="sm"
            onClick={() => {
              dispatch({
                type: "add",
                element: newElement(type, definition, { label: t(kind.labelKey) }),
                toBack: kind.toBack,
              });
            }}
          >
            + {t(kind.labelKey)}
          </Button>
        ))}
    </>
  );
}

function BackgroundControls({
  hasImage,
  opacity,
  onOpacity,
  onChoose,
  onRemove,
}: {
  hasImage: boolean;
  opacity: number;
  onOpacity: (value: number) => void;
  onChoose: (file: File) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-3 border-t pt-4">
      <h2 className="text-sm font-semibold">{t("diagrams.editor.background")}</h2>
      <input
        ref={input}
        type="file"
        className="hidden"
        aria-label={t("diagrams.editor.changeBackground")}
        accept={BACKGROUND_TYPES.join(",")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Permite volver a elegir el mismo archivo.
          e.target.value = "";
          if (file) onChoose(file);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => input.current?.click()}>
          <ImagePlus /> {t("diagrams.editor.changeBackground")}
        </Button>
        {hasImage && (
          <Button variant="ghost" size="sm" onClick={onRemove}>
            {t("diagrams.editor.removeBackground")}
          </Button>
        )}
      </div>
      {hasImage && (
        <label className="block space-y-1 text-xs">
          <span>{t("diagrams.editor.opacity")}</span>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            className="w-full"
            value={opacity}
            onChange={(e) => {
              onOpacity(e.target.valueAsNumber);
            }}
          />
        </label>
      )}
    </div>
  );
}
