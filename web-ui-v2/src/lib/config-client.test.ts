import { describe, it, expect, vi, beforeEach } from "vitest";
import { configApi, readConfigError } from "./config-client";
import { useConfigSession } from "@/store/config-session";

const EDGE = {
  site_code: "plant-a",
  edge_code: "edge-1",
  name: "Edge 1",
  revision: "100",
  last_seen_at: null,
  online: false,
  published_version: null,
  pending_changes: 3,
  apply_state: "unmanaged",
  reported_hash: null,
  agent_version: null,
};

const NODE = {
  code: "n",
  name: "N",
  revision: "1",
  enabled: true,
  in_published: false,
  ever_published: false,
};

const TREE = {
  edge: EDGE,
  connections: [
    {
      ...NODE,
      driver_type: "S7",
      metadata_json: null,
      editable: true,
      state: null,
      severity: null,
      reason: null,
      last_change_at: null,
      devices: [
        {
          ...NODE,
          metadata_json: { a: 1 },
          tags: [
            {
              ...NODE,
              metadata_json: [],
              canonical: null,
              value_type: "f32",
              source: "v:0:f32",
              unit: null,
              value: 12.5,
              quality: "Good",
              ts: "2026-12-23T10:00:00Z",
            },
          ],
        },
      ],
    },
  ],
  orphan_devices: [],
};

function respond(body: unknown, status = 200) {
  const mock = vi.fn(async (_path: string, _init?: RequestInit) => {
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function headersOf(mock: ReturnType<typeof respond>): Record<string, string> {
  return (mock.mock.calls[0][1]?.headers ?? {}) as Record<string, string>;
}

const WRITTEN = { code: "c1", revision: "2" };
const OK = { ok: true };
const PUBLISHED = { version: 2, config_hash: "abc" };
const TAG = {
  code: "t1",
  name: "T",
  device_code: "d1",
  canonical: null,
  value_type: "f32",
  source: "v:0:f32",
  unit: null,
  metadata_json: {},
};

const WRITES: Array<[string, string, unknown, () => Promise<unknown>]> = [
  [
    "POST",
    "/api/config/edges",
    WRITTEN,
    () => configApi.createEdge({ site_code: "plant-a", edge_code: "e", name: "E" }),
  ],
  [
    "PATCH",
    "/api/config/edges/e%201",
    WRITTEN,
    () => configApi.updateEdge("e 1", { name: "E", revision: "1" }),
  ],
  [
    "POST",
    "/api/config/edges/e/connections",
    WRITTEN,
    () =>
      configApi.createConnection("e", {
        code: "c1",
        name: "C",
        driver_type: "S7",
        metadata_json: {},
      }),
  ],
  [
    "PATCH",
    "/api/config/edges/e/connections/c%2F1",
    WRITTEN,
    () => configApi.updateConnection("e", "c/1", { revision: "1", enabled: false }),
  ],
  [
    "DELETE",
    "/api/config/edges/e/connections/c1?revision=7",
    OK,
    () => configApi.deleteConnection("e", "c1", "7"),
  ],
  [
    "POST",
    "/api/config/edges/e/devices",
    WRITTEN,
    () =>
      configApi.createDevice("e", {
        code: "d1",
        name: "D",
        connection_code: "c1",
        metadata_json: {},
      }),
  ],
  [
    "PATCH",
    "/api/config/edges/e/devices/d1",
    WRITTEN,
    () => configApi.updateDevice("e", "d1", { revision: "1" }),
  ],
  [
    "DELETE",
    "/api/config/edges/e/devices/d1?revision=7",
    OK,
    () => configApi.deleteDevice("e", "d1", "7"),
  ],
  ["POST", "/api/config/edges/e/tags", WRITTEN, () => configApi.createTag("e", TAG)],
  [
    "PATCH",
    "/api/config/edges/e/tags/t1",
    WRITTEN,
    () => configApi.updateTag("e", "t1", { revision: "1" }),
  ],
  [
    "DELETE",
    "/api/config/edges/e/tags/t1?revision=7",
    OK,
    () => configApi.deleteTag("e", "t1", "7"),
  ],
  [
    "POST",
    "/api/config/edges/e/publish",
    PUBLISHED,
    () => configApi.publish("e", { draft_hash: "h", base_version: 1, confirm_drivers: false }),
  ],
  [
    "POST",
    "/api/config/edges/e/rollback",
    PUBLISHED,
    () => configApi.rollback("e", { version: 1, expected_version: 2, draft_hash: "d1" }),
  ],
];

beforeEach(() => {
  sessionStorage.clear();
  useConfigSession.setState({ operator: "Muñoz", key: "secreta" });
});

describe("escrituras", () => {
  it.each(WRITES)("%s %s envía la clave y el operador", async (method, path, body, call) => {
    const mock = respond(body);

    await expect(call()).resolves.toEqual(body);

    expect(mock.mock.calls[0][0]).toBe(path);
    expect(mock.mock.calls[0][1]?.method).toBe(method);
    expect(headersOf(mock)).toMatchObject({
      "x-config-key": "secreta",
      "x-config-operator": "Mu%C3%B1oz",
    });
    expect(mock.mock.calls[0][0]).not.toContain("secreta");
  });

  it.each(WRITES)("%s %s bloquea la sesión ante un 401", async (_method, _path, _body, call) => {
    respond({ code: "bad_key", message: "Clave incorrecta" }, 401);

    await expect(call()).rejects.toMatchObject({ status: 401 });

    expect(useConfigSession.getState()).toMatchObject({ operator: null, key: null });
    expect(sessionStorage.getItem("ifascada-config-session")).not.toContain("secreta");
  });

  it("envía el cuerpo como JSON", async () => {
    const mock = respond(WRITTEN);
    await configApi.updateConnection("e", "c1", { revision: "1", metadata_patch: { host: "h" } });

    expect(headersOf(mock)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(mock.mock.calls[0][1]?.body as string)).toEqual({
      revision: "1",
      metadata_patch: { host: "h" },
    });
  });

  it("un 409 no bloquea la sesión", async () => {
    respond({ code: "stale_revision", message: "Cambió" }, 409);

    await expect(configApi.updateEdge("e", { name: "E", revision: "1" })).rejects.toMatchObject({
      status: 409,
    });

    expect(useConfigSession.getState().key).toBe("secreta");
  });
});

describe("lecturas", () => {
  it.each([
    ["/api/config/edges", [EDGE], () => configApi.listEdges()],
    ["/api/config/edges/e", TREE, () => configApi.getTree("e")],
    [
      "/api/config/edges/e/review",
      { draft_hash: "h", base_version: null, changes: [], issues: [], simulated: [] },
      () => configApi.review("e"),
    ],
    ["/api/config/edges/e/versions", [], () => configApi.versions("e")],
  ])("%s no envía la clave", async (path, body, call) => {
    const mock = respond(body);

    await call();

    expect(mock.mock.calls[0][0]).toBe(path);
    expect(headersOf(mock)).not.toHaveProperty("x-config-key");
    expect(headersOf(mock)).not.toHaveProperty("x-config-operator");
  });

  it("tolera metadata_json que no es un objeto y conserva el valor del tag", async () => {
    respond(TREE);

    const tree = await configApi.getTree("e");

    const connection = tree.connections[0];
    expect(connection.metadata_json).toEqual({});
    expect(connection.devices[0].metadata_json).toEqual({ a: 1 });
    expect(connection.devices[0].tags[0]).toMatchObject({ metadata_json: {}, value: 12.5 });
  });

  it("un 401 en una lectura no bloquea la sesión", async () => {
    respond({ code: "x", message: "x" }, 401);

    await expect(configApi.listEdges()).rejects.toMatchObject({ status: 401 });

    expect(useConfigSession.getState().key).toBe("secreta");
  });
});

describe("readConfigError", () => {
  it("expone el código, los problemas y los drivers", async () => {
    const body = {
      code: "invalid_draft",
      message: "Hay errores",
      issues: [{ entity: "tag", code: "t1", field: "source", message: "Dirección inválida" }],
    };
    respond(body, 422);

    const error = await configApi
      .publish("e", { draft_hash: "h", base_version: 1, confirm_drivers: false })
      .catch((e: unknown) => e);

    expect(readConfigError(error)).toEqual(body);
  });

  it("devuelve null si el error no trae un cuerpo del módulo", () => {
    expect(readConfigError(new TypeError("Failed to fetch"))).toBeNull();
  });
});
