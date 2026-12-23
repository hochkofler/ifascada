import { vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/lib/i18n";
import type { z } from "zod";
import type {
  ConfigReview,
  ConfigVersion,
  EdgeSummary,
  EdgeTree,
  rollbackPreviewSchema,
  versionChangesSchema,
} from "@/lib/config-schemas";
import { useConfigSession } from "@/store/config-session";
import { ConfigWorkspace } from "./config-page";

/** Central simulado para los tests de revisar, aplicar y volver atrás. */

export const summary: EdgeSummary = {
  site_code: "plant-a",
  edge_code: "th-mp01",
  name: "Termohigrómetros",
  revision: "e1",
  last_seen_at: null,
  online: true,
  published_version: 3,
  pending_changes: 2,
  apply_state: "applied",
  reported_hash: null,
  agent_version: null,
};

const published = { enabled: true, in_published: true, ever_published: true };

const tree: EdgeTree = {
  edge: summary,
  orphan_devices: [],
  connections: [
    {
      ...published,
      code: "PLC-TH",
      name: "PLC de sala",
      revision: "c1",
      metadata_json: { transport: { host: "10.0.0.1", port: 102 } },
      driver_type: "S7",
      editable: true,
      state: null,
      severity: null,
      reason: null,
      last_change_at: null,
      devices: [
        {
          ...published,
          code: "TH-B01",
          name: "TH-B01",
          revision: "d1",
          metadata_json: {},
          tags: [
            {
              ...published,
              code: "tag_temp",
              name: "Temperatura sala",
              revision: "t1",
              metadata_json: { update_mode: "polling", interval_ms: 1000 },
              canonical: "PLANT_A.GEN.GEN.TH_B01.TEMP.PV",
              value_type: "float",
              source: "v:8036:f32",
              unit: "°C",
              value: null,
              quality: null,
              ts: null,
            },
          ],
        },
      ],
    },
  ],
};

export const review: ConfigReview = {
  draft_hash: "hash-1",
  base_version: 3,
  changes: [
    {
      entity: "connection",
      code: "PLC-TH",
      kind: "changed",
      fields: [{ path: "transport.host", before: "10.0.0.1", after: "10.0.0.2" }],
    },
    {
      entity: "tag",
      code: "tag_temp",
      kind: "added",
      fields: [{ path: "source", before: null, after: "v:8036:f32" }],
    },
  ],
  issues: [],
  simulated: [],
};

export const version = (n: number, over: Partial<ConfigVersion> = {}): ConfigVersion => ({
  version: n,
  kind: "publish",
  source_version: null,
  config_hash: `h${n}`,
  author: "Ana",
  comment: null,
  created_at: "2026-12-20T12:00:00Z",
  ...over,
});

type Preview = z.infer<typeof rollbackPreviewSchema>;

export const rename = (before: string, after: string): ConfigReview["changes"][number] => ({
  entity: "tag",
  code: "tag_temp",
  kind: "changed",
  fields: [{ path: "name", before, after }],
});

type Reply = { status?: number; body: unknown };

export type Central = {
  edge: EdgeSummary;
  review: ConfigReview;
  versions: ConfigVersion[];
  changes: z.infer<typeof versionChangesSchema>;
  preview: Preview;
  writes: { path: string; body: unknown }[];
  /** Respuestas a las próximas escrituras; sin ninguna, el central acepta. */
  replies: (Reply | Promise<Reply>)[];
  gets: string[];
  /** Retiene la próxima lectura de la revisión hasta llamar a lo que devuelve. */
  holdReview: () => () => void;
};

const json = ({ status = 200, body }: Reply) => new Response(JSON.stringify(body), { status });

export function fakeCentral(): Central {
  let held: Promise<void> | undefined;
  const central: Central = {
    edge: summary,
    review,
    versions: [
      version(3),
      version(2, { comment: "Cambio de IP" }),
      version(1, { kind: "baseline" }),
    ],
    changes: {
      previous_version: 2,
      changes: [rename("Uno", "Dos")],
      catalog_changes: [
        {
          entity: "device",
          code: "TH-B01",
          kind: "changed",
          fields: [{ path: "name", before: "Sala", after: "Sala norte" }],
        },
      ],
    },
    preview: {
      current_version: 3,
      changes: [rename("Dos", "Uno")],
      catalog_changes: [],
      discarded: [],
      restores_draft: true,
      draft_hash: "d1",
    },
    writes: [],
    replies: [],
    gets: [],
    holdReview: () => {
      let release!: () => void;
      held = new Promise((resolve) => (release = resolve));
      return release;
    },
  };
  sessionStorage.clear();
  useConfigSession.setState({ operator: "Ana", key: "secreta" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/api/config/session") return json({ body: { ok: true } });
      if ((init?.method ?? "GET") === "GET") {
        central.gets.push(path);
        if (path === "/api/config/edges") return json({ body: [central.edge] });
        if (path.endsWith("/review")) {
          await held;
          return json({ body: central.review });
        }
        if (path.endsWith("/changes")) return json({ body: central.changes });
        if (path.endsWith("/rollback-preview")) return json({ body: central.preview });
        if (path.endsWith("/versions")) return json({ body: central.versions });
        return json({ body: { ...tree, edge: central.edge } });
      }
      central.writes.push({ path, body: JSON.parse(String(init?.body)) });
      return json(await (central.replies.shift() ?? { body: { version: 4, config_hash: "h4" } }));
    })
  );
  return central;
}

export function renderWorkspace() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConfigWorkspace selectedEdge="th-mp01" onSelectEdge={() => {}} />
    </QueryClientProvider>
  );
  return { client };
}

export const press = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole("button", { name }));
