import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import "@/lib/i18n";
import "@/components/app-shell-chrome/i18n";
import type { ConnectionNode, EdgeSummary, EdgeTree, TagNode } from "@/lib/config-schemas";
import { routeTree } from "@/routeTree.gen";
import { useConfigSession } from "@/store/config-session";
import { ConfigPage, type ConfigPageProps } from "./config-page";

const summary = (edge_code: string, over: Partial<EdgeSummary> = {}): EdgeSummary => ({
  site_code: "plant-a",
  edge_code,
  name: edge_code,
  revision: "1",
  last_seen_at: "2026-12-23T10:00:00Z",
  online: true,
  published_version: 1,
  pending_changes: 0,
  apply_state: "applied",
  reported_hash: null,
  agent_version: null,
  ...over,
});

const tag = (code: string, over: Partial<TagNode> = {}): TagNode => ({
  code,
  name: code,
  revision: "1",
  metadata_json: {},
  enabled: true,
  in_published: true,
  ever_published: true,
  canonical: null,
  value_type: "f32",
  source: "v:8036:f32",
  unit: "°C",
  value: 22.4,
  quality: "Good",
  ts: "2026-12-23T10:00:00Z",
  ...over,
});

const connection: ConnectionNode = {
  code: "plc-th",
  name: "PLC-TH-MP",
  revision: "1",
  metadata_json: { transport: { host: "192.168.103.249" } },
  enabled: true,
  in_published: true,
  ever_published: true,
  driver_type: "S7",
  editable: true,
  state: "Connected",
  severity: "info",
  reason: null,
  last_change_at: null,
  devices: [
    {
      code: "th-b01",
      name: "TH-B01",
      revision: "1",
      metadata_json: {},
      enabled: true,
      in_published: true,
      ever_published: true,
      tags: [
        tag("Temperatura"),
        tag("Humedad", { in_published: false, source: "v:8040:f32", value: 61 }),
      ],
    },
  ],
};

const edges = [
  summary("th-mp01", { pending_changes: 3 }),
  summary("prd01", { online: false }),
  summary("nuevo", { online: false, last_seen_at: null, published_version: null }),
];

const tree = (over: Partial<EdgeSummary> = {}): EdgeTree => ({
  edge: { ...edges[0]!, ...over },
  connections: [connection],
  orphan_devices: [],
});

function serve(current: EdgeTree = tree()) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      const body = path === "/api/config/edges" ? edges : current;
      return new Response(JSON.stringify(body), { status: 200 });
    })
  );
}

function renderPage(props: Partial<ConfigPageProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ConfigPage selectedEdge="th-mp01" onSelectEdge={() => {}} {...props} />
    </QueryClientProvider>
  );
}

/** El estado del edge elegido: la lista tiene el suyo por cada edge. */
async function headerStatus() {
  const heading = await screen.findByRole("heading", { level: 2 });
  return within(heading.closest("header")!).getByTestId("edge-status");
}

const unlock = () => useConfigSession.setState({ operator: "Ana", key: "secreta" });

beforeEach(() => {
  useConfigSession.getState().lock();
  sessionStorage.clear();
  serve();
  // jsdom no implementa scrollTo, y el router lo llama al navegar.
  vi.stubGlobal("scrollTo", () => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ConfigPage", () => {
  it("lista los edges con su estado en texto y avisa los cambios sin aplicar", async () => {
    renderPage();

    const list = await screen.findByRole("navigation", { name: "Edges" });
    expect(await within(list).findByRole("button", { name: /th-mp01/ })).toHaveAttribute(
      "aria-current",
      "true"
    );
    expect(within(list).getByRole("button", { name: /th-mp01/ })).toHaveTextContent(
      "3 cambios sin aplicar"
    );
    expect(within(list).getByRole("button", { name: /prd01/ })).toHaveTextContent("Apagado");
    expect(within(list).getByRole("button", { name: /nuevo/ })).toHaveTextContent("Nunca reportó");
    expect(await screen.findByTestId("apply-state")).toHaveTextContent("3 cambios sin aplicar");
  });

  it("muestra el árbol con dirección, valor, hora y estado de cada tag", async () => {
    renderPage();

    expect(await screen.findByText("192.168.103.249", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Conectada")).toBeInTheDocument();
    const row = screen.getByRole("row", { name: /Temperatura/ });
    expect(row).toHaveTextContent("v:8036:f32");
    expect(row).toHaveTextContent("22,4 °C");
    expect(row).toHaveTextContent("Buena");
    expect(within(row).getByRole("time")).toHaveAttribute("datetime", "2026-12-23T10:00:00Z");

    const pending = screen.getByRole("row", { name: /Humedad/ });
    expect(pending).toHaveTextContent("Sin aplicar");
    expect(pending).not.toHaveTextContent("61");
  });

  it("con el edge apagado no muestra el último estado ni el último valor como vigentes", async () => {
    serve(tree({ online: false }));
    renderPage();

    const row = await screen.findByRole("row", { name: /Temperatura/ });
    expect(row).toHaveTextContent("Sin datos del edge");
    expect(row).not.toHaveTextContent("22,4");
    expect(screen.queryByText("Conectada")).not.toBeInTheDocument();
    expect(await headerStatus()).toHaveTextContent("Apagado");
    expect(await headerStatus()).toHaveAttribute("data-tone", "neutral");
  });

  it("de un edge que nunca reportó lo dice", async () => {
    serve(tree({ online: false, last_seen_at: null }));
    renderPage();

    expect(await headerStatus()).toHaveTextContent("Nunca reportó");
  });

  it("los nodos se pliegan con el teclado", async () => {
    renderPage();
    const toggle = await screen.findByRole("button", { name: /PLC-TH-MP/, expanded: true });

    toggle.focus();
    await userEvent.keyboard("{Enter}");

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("row", { name: /Temperatura/ })).not.toBeInTheDocument();
  });

  it("al elegir un edge lo avisa", async () => {
    const onSelectEdge = vi.fn();
    renderPage({ onSelectEdge });

    await userEvent.click(await screen.findByRole("button", { name: /prd01/ }));

    expect(onSelectEdge).toHaveBeenCalledWith("prd01");
  });

  it.each(["Agregar equipo", "Revisar y aplicar", "Editar PLC-TH-MP", "Editar Temperatura"])(
    "sin sesión «%s» abre el desbloqueo",
    async (name) => {
      renderPage();

      await userEvent.click(await screen.findByRole("button", { name }));

      expect(screen.getByRole("dialog", { name: "Desbloquear la edición" })).toBeInTheDocument();
    }
  );

  it("con sesión un botón sin destino queda deshabilitado", async () => {
    unlock();
    renderPage();

    expect(await screen.findByRole("button", { name: "Agregar equipo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Revisar y aplicar" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Editar Temperatura" })).toBeDisabled();
  });

  it("con sesión cada botón avisa qué se quiere editar", async () => {
    unlock();
    const actions = { addEquipment: vi.fn(), review: vi.fn(), edit: vi.fn() };
    renderPage({ actions });

    await userEvent.click(await screen.findByRole("button", { name: "Agregar equipo" }));
    await userEvent.click(screen.getByRole("button", { name: "Revisar y aplicar" }));
    await userEvent.click(screen.getByRole("button", { name: "Editar Temperatura" }));

    expect(actions.addEquipment).toHaveBeenCalledWith("th-mp01");
    expect(actions.review).toHaveBeenCalledWith("th-mp01");
    expect(actions.edit).toHaveBeenCalledWith({
      edge: "th-mp01",
      entity: "tag",
      code: "Temperatura",
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("si central no responde lo dice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 }))
    );
    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo actualizar");
  });
});

describe("ConfigPage: lo que heredan los hijos", () => {
  const device = connection.devices[0]!;
  const withConnection = (over: Partial<ConnectionNode>): EdgeTree => ({
    ...tree(),
    connections: [{ ...connection, ...over }],
  });

  it("bajo una conexión de solo lectura no hay botones de edición", async () => {
    serve(withConnection({ editable: false }));
    renderPage();

    expect(await screen.findByRole("row", { name: /Temperatura/ })).toBeInTheDocument();
    for (const name of ["Editar PLC-TH-MP", "Editar TH-B01", "Editar Temperatura"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("los equipos sin conexión y sus tags son de solo lectura", async () => {
    serve({ ...tree(), connections: [], orphan_devices: [device] });
    renderPage();

    expect(await screen.findByRole("row", { name: /Temperatura/ })).toBeInTheDocument();
    for (const name of ["Editar TH-B01", "Editar Temperatura"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("con la conexión desactivada el equipo y los tags se ven desactivados y sin lectura", async () => {
    serve(withConnection({ enabled: false }));
    renderPage();

    const row = await screen.findByRole("row", { name: /Temperatura/ });
    expect(row).toHaveTextContent("Desactivado porque la conexión está desactivada");
    expect(row).not.toHaveTextContent("22,4");
    expect(within(row).queryByRole("time")).not.toBeInTheDocument();
    // El equipo y sus dos tags.
    expect(screen.getAllByText("Desactivado porque la conexión está desactivada")).toHaveLength(3);
    // Se sigue pudiendo editar, para volver a activar.
    expect(screen.getByRole("button", { name: "Editar Temperatura" })).toBeInTheDocument();
  });

  it("con el equipo desactivado los tags se ven desactivados y sin lectura", async () => {
    serve(withConnection({ devices: [{ ...device, enabled: false }] }));
    renderPage();

    const row = await screen.findByRole("row", { name: /Temperatura/ });
    expect(row).toHaveTextContent("Desactivado porque el equipo está desactivado");
    expect(row).not.toHaveTextContent("22,4");
    expect(within(row).queryByRole("time")).not.toBeInTheDocument();
    expect(screen.getByText("Conectada")).toBeInTheDocument();
  });

  it("con los padres activos otra vez se muestra la lectura", async () => {
    serve(withConnection({ enabled: false }));
    renderPage();
    const row = () => screen.getByRole("row", { name: /Temperatura/ });
    await screen.findByRole("row", { name: /Temperatura/ });
    expect(row()).not.toHaveTextContent("22,4");

    cleanup();
    serve(withConnection({ enabled: true, devices: [{ ...device, enabled: true }] }));
    renderPage();

    await screen.findByRole("row", { name: /Temperatura/ });
    expect(row()).toHaveTextContent("22,4 °C");
    expect(within(row()).getByRole("time")).toBeInTheDocument();
    expect(screen.queryByText(/Desactivado porque/)).not.toBeInTheDocument();
  });
});

describe("valor y modo simulado", () => {
  const device = connection.devices[0]!;
  const withConnection = (over: Partial<ConnectionNode>): EdgeTree => ({
    ...tree(),
    connections: [{ ...connection, ...over }],
  });
  const withTag = (over: Partial<TagNode>) =>
    withConnection({ devices: [{ ...device, tags: [tag("Peso", over)] }] });

  it.each([
    ["12.3456 g", "12.3456 g"],
    ['{"value":330,"unit":"g"}', '{"value":330,"unit":"g"}'],
    ["12.5", "12.5 g"],
    ["OK", "OK g"],
  ])("la lectura «%s» se muestra con una sola unidad", async (value, shown) => {
    serve(withTag({ value, unit: "g" }));
    renderPage();

    const row = await screen.findByRole("row", { name: /Peso/ });
    expect(within(row).getAllByRole("cell")[2]!.querySelector("span")!.textContent).toBe(shown);
  });

  const mock = (enabled: boolean) => ({ transport: { mock: { enabled, frames: ["1 g"] } } });

  it("marca con texto la conexión simulada, también si está desactivada", async () => {
    serve(
      withConnection({ driver_type: "SerialAscii", metadata_json: mock(true), enabled: false })
    );
    renderPage();

    expect(await screen.findByText("Simulada")).toBeInTheDocument();
  });

  it.each([
    ["SerialAscii", false],
    ["ModbusRTU", true],
  ])("%s con mock.enabled=%s no se marca", async (driver_type, enabled) => {
    serve(withConnection({ driver_type, metadata_json: mock(enabled) }));
    renderPage();

    await screen.findByRole("row", { name: /Temperatura/ });
    expect(screen.queryByText("Simulada")).not.toBeInTheDocument();
  });
});

describe("ruta /config", () => {
  it("conserva el edge elegido en la URL aunque el contexto operativo se sincronice", async () => {
    const history = createMemoryHistory({ initialEntries: ["/config?edge=th-mp01"] });
    const router = createRouter({ routeTree, history });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );

    expect(await screen.findByRole("row", { name: /Temperatura/ })).toBeInTheDocument();
    await vi.waitFor(() => expect(router.state.location.search).toHaveProperty("site"));
    expect(router.state.location.search).toHaveProperty("edge", "th-mp01");

    await userEvent.click(screen.getByRole("button", { name: /prd01/ }));

    await vi.waitFor(() => expect(router.state.location.search).toHaveProperty("edge", "prd01"));
  });
});
