import { useState } from "react";
import { useForm, type FieldErrors as RhfErrors } from "react-hook-form";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  configApi,
  type ConnectionPatch,
  type DevicePatch,
  type TagPatch,
} from "@/lib/config-client";
import type { FieldErrors, FormValues } from "./form-rules";
import {
  applyMergePatch,
  formatJson,
  mergeThreeWay,
  parseJsonObject,
  sameJson,
  setAtPath,
  type JsonObject,
} from "./json-object";
import { conflictId, rebaseValues, type Conflict } from "./rebase";
import { findNode, treeKey, type NodeRef } from "./tree-lookup";
import { useUnsavedChanges } from "./panel-context";
import { useConfigWrite } from "./use-config-write";

/** Lo que tienen en común conexiones, equipos y tags. */
export type CatalogNode = {
  code: string;
  name: string;
  revision: string;
  enabled: boolean;
  ever_published: boolean;
  metadata_json: JsonObject;
};

export type SavedNode = { code: string; name: string; metadata: JsonObject; values: FormValues };

/** Lo propio de cada entidad. Los valores siempre incluyen `code` y `name`. */
export type NodeSpec<N extends CatalogNode> = {
  entity: NodeRef["entity"];
  /** Valores en pantalla de un nodo, o los iniciales de uno nuevo. */
  values: (node: N | undefined) => FormValues;
  validate: (values: FormValues) => FieldErrors;
  /** Campos que viven en `metadata_json`: con el JSON abierto no se muestran ni se validan. */
  metadataFields: readonly string[];
  /** Campos del PATCH fuera de `metadata_json` y del nombre, solo los que cambiaron. */
  columns?: (before: FormValues, after: FormValues) => JsonObject;
  /** `before` es `null` en un alta. */
  metadataPatch: (metadata: JsonObject, before: FormValues | null, after: FormValues) => JsonObject;
  create: (values: FormValues, metadata: JsonObject) => Promise<{ code: string }>;
  /** Clave del texto con que el formulario nombra un campo, salvo `name`. */
  label: (field: string) => string;
  /** Prefijo de las claves de las opciones, en los campos que son listas. */
  options?: Record<string, string>;
};

type PatchBody = { revision: string } & JsonObject;

const API = {
  connection: {
    update: (edge: string, code: string, body: PatchBody) =>
      configApi.updateConnection(edge, code, body as ConnectionPatch),
    remove: configApi.deleteConnection,
  },
  device: {
    update: (edge: string, code: string, body: PatchBody) =>
      configApi.updateDevice(edge, code, body as DevicePatch),
    remove: configApi.deleteDevice,
  },
  tag: {
    update: (edge: string, code: string, body: PatchBody) =>
      configApi.updateTag(edge, code, body as TagPatch),
    remove: configApi.deleteTag,
  },
};

const isEmpty = (value: JsonObject) => Object.keys(value).length === 0;

function visibleErrors(
  found: FieldErrors,
  t: TFunction,
  ignore: (name: string) => boolean
): RhfErrors<FormValues> {
  const errors: RhfErrors<FormValues> = {};
  for (const [name, error] of Object.entries(found)) {
    if (!error || ignore(name)) continue;
    const { key, ...limits } = error;
    errors[name] = { type: "validate", message: t(key, limits) };
  }
  return errors;
}

/** Los metadatos con lo escrito en el formulario. */
function writtenMetadata<N extends CatalogNode>(
  spec: NodeSpec<N>,
  base: N | undefined,
  values: FormValues
): JsonObject {
  const metadata = base?.metadata_json ?? {};
  // Contra un formulario en blanco, un alta muestra también los valores iniciales.
  const blank = Object.fromEntries(Object.keys(values).map((name) => [name, ""]));
  const before = base ? spec.values(base) : blank;
  return applyMergePatch(metadata, spec.metadataPatch(metadata, before, values));
}

export type NodeEditorOptions<N extends CatalogNode> = {
  edge: string;
  spec: NodeSpec<N>;
  /** Copia tomada al abrir: el refresco del árbol no la cambia. Sin ella es un alta. */
  node?: N;
  onLocked: () => void;
  onCreated?: (saved: SavedNode) => void;
  onClose: () => void;
};

export function useNodeEditor<N extends CatalogNode>({
  edge,
  spec,
  node,
  onLocked,
  onCreated,
  onClose,
}: NodeEditorOptions<N>) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { busy, failure, run, write } = useConfigWrite(onLocked);
  /** Con qué se compara lo escrito: cambia solo al recargar o al activar y desactivar. */
  const [base, setBase] = useState(node);
  const [json, setJson] = useState<{ opened: string; text: string } | null>(null);
  const [jsonInvalid, setJsonInvalid] = useState(false);
  const [gone, setGone] = useState(false);
  /** Lo que otra persona también cambió: no se guarda hasta elegir en cada uno. */
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const metadata = base?.metadata_json ?? {};
  const api = API[spec.entity];

  const form = useForm<FormValues>({
    defaultValues: spec.values(node),
    resolver: (values) => {
      const before = base && spec.values(base);
      const errors = visibleErrors(spec.validate(values), t, (name) => {
        // Lo que ya estaba mal no impide corregir otra cosa: el central avisa al revisar.
        const untouched = before !== undefined && before[name] === values[name];
        return untouched || (json !== null && spec.metadataFields.includes(name));
      });
      return isEmpty(errors) ? { values, errors: {} } : { values: {}, errors };
    },
  });

  const typing = Object.keys(form.formState.dirtyFields).length > 0;
  useUnsavedChanges(typing || (json !== null && json.text !== json.opened));

  const metadataPatch = (after: FormValues) =>
    spec.metadataPatch(metadata, base ? spec.values(base) : null, after);

  async function save(after: FormValues) {
    if (conflicts.length > 0) return;
    const typed = json && parseJsonObject(json.text);
    setJsonInvalid(json !== null && typed === null);
    if (json && !typed) return;

    const name = after.name!.trim();
    if (!base) {
      const full = typed ?? applyMergePatch({}, metadataPatch(after));
      const created = await write(() => spec.create({ ...after, name }, full));
      if (created) {
        onCreated?.({ code: created.code, name, metadata: full, values: after });
      }
      return;
    }

    const before = spec.values(base);
    const changes: JsonObject = { ...spec.columns?.(before, after) };
    if (after.name !== before.name) changes.name = name;
    if (typed) {
      if (!sameJson(metadata, typed)) changes.metadata_json = typed;
    } else {
      const patch = metadataPatch(after);
      if (!isEmpty(patch)) changes.metadata_patch = patch;
    }
    if (isEmpty(changes)) return onClose();
    const saved = await write(() =>
      api.update(edge, base.code, { revision: base.revision, ...changes })
    );
    if (saved) onClose();
  }

  async function toggleEnabled() {
    if (!base) return;
    const enabled = !base.enabled;
    const saved = await write(() =>
      api.update(edge, base.code, { revision: base.revision, enabled })
    );
    if (!saved) return;
    // El central guarda el `enabled` de un tag dentro de su metadata.
    const next = spec.entity === "tag" ? { ...metadata, enabled } : metadata;
    setBase({ ...base, revision: saved.revision, enabled, metadata_json: next });
  }

  async function remove() {
    if (base && (await write(() => api.remove(edge, base.code, base.revision)))) onClose();
  }

  /**
   * Trae la versión actual y vuelve a poner encima lo que la persona había cambiado. Lo que ambos
   * cambiaron distinto queda en `conflicts`.
   */
  async function reload() {
    if (!base) return;
    const typed = json && parseJsonObject(json.text);
    setJsonInvalid(json !== null && typed === null);
    if (json && !typed) return;

    const tree = await run(() => configApi.getTree(edge));
    if (!tree) return;
    queryClient.setQueryData(treeKey(edge), tree);
    const fresh = findNode(tree, { entity: spec.entity, code: base.code })?.[spec.entity] as
      N | undefined;
    if (!fresh) return setGone(true);
    const before = spec.values(base);
    const current = spec.values(fresh);
    const written = { ...form.getValues() };
    if (typed) {
      // Con el JSON abierto manda el JSON: los campos que reemplaza vuelven a los del central.
      for (const name of spec.metadataFields) written[name] = before[name]!;
    }
    const rebased = rebaseValues(before, current, written);
    form.reset(current);
    for (const [name, value] of Object.entries(rebased.values)) {
      if (value !== current[name]) form.setValue(name, value, { shouldDirty: true });
    }
    const found: Conflict[] = rebased.conflicts;
    if (typed) {
      const { merged, conflicts: inJson } = mergeThreeWay(metadata, fresh.metadata_json, typed);
      setJson({ opened: formatJson(fresh.metadata_json), text: formatJson(merged) });
      found.push(...inJson);
    }
    setConflicts(found);
    setBase(fresh);
  }

  function resolve(id: string, pick: "central" | "mine") {
    const conflict = conflicts.find((candidate) => conflictId(candidate) === id);
    if (!conflict) return;
    if (pick === "central") {
      if ("field" in conflict) {
        form.setValue(conflict.field, conflict.central, { shouldDirty: true });
      } else {
        const { path, central } = conflict;
        // El texto no se puede editar mientras haya conflictos, así que sigue siendo válido.
        const root = parseJsonObject(json!.text)!;
        setJson({ ...json!, text: formatJson(setAtPath(root, path, central)) });
      }
    }
    setConflicts(conflicts.filter((candidate) => candidate !== conflict));
  }

  function openJson() {
    const text = formatJson(writtenMetadata(spec, base, form.getValues()));
    setJson({ opened: text, text });
  }

  function closeJson() {
    setJson(null);
    setJsonInvalid(false);
  }

  function editJson(text: string) {
    setJson((current) => current && { ...current, text });
    setJsonInvalid(false);
  }

  return {
    form,
    base,
    json: json && { text: json.text, changed: json.text !== json.opened, invalid: jsonInvalid },
    openJson,
    closeJson,
    editJson,
    submit: form.handleSubmit(save),
    toggleEnabled,
    remove,
    reload,
    busy,
    failure,
    gone,
    conflicts,
    resolve,
  };
}
