import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/lib/i18n";
import type {
  ConnectionNode,
  DeviceNode,
  EdgeSummary,
  EdgeTree,
  TagNode,
} from "@/lib/config-schemas";
import { useConfigSession } from "@/store/config-session";
import { ConfigWorkspace } from "./config-page";

const summary = (edge_code: string, over: Partial<EdgeSummary> = {}): EdgeSummary => ({
  site_code: "plant-a",
  edge_code,
  name: edge_code,
  revision: "e1",
  last_seen_at: null,
  online: false,
  published_version: 1,
  pending_changes: 0,
  apply_state: "applied",
  reported_hash: null,
  agent_version: null,
  ...over,
});

const tagNode: TagNode = {
  code: "tag_th_b01_temp",
  name: "Temp",
  revision: "t1",
  metadata_json: { update_mode: "polling", interval_ms: 1000, automations: [{ id: "a" }] },
  enabled: true,
  in_published: true,
  ever_published: true,
  canonical: "PLANT_A.GEN.GEN.TH_B01.TEMP.PV",
  value_type: "float",
  source: "v:8036:f32|valid=v:8336:i16=1",
  unit: "°C",
  value: null,
  quality: null,
  ts: null,
};

const deviceNode: DeviceNode = {
  code: "TH-B01",
  name: "TH-B01",
  revision: "d1",
  metadata_json: {},
  enabled: true,
  in_published: true,
  ever_published: true,
  tags: [tagNode],
};

const connectionNode: ConnectionNode = {
  code: "PLC-TH",
  name: "PLC-TH",
  revision: "c1",
  metadata_json: { transport: { host: "10.0.0.1", port: 102 }, automations: [{ id: "x" }] },
  enabled: true,
  in_published: true,
  ever_published: true,
  driver_type: "S7",
  editable: true,
  state: null,
  severity: null,
  reason: null,
  last_change_at: null,
  devices: [deviceNode],
};

type Reply = { status?: number; body: unknown };
type Write = { method: string; path: string; body: Record<string, unknown> | undefined };

let edges: EdgeSummary[];
let tree: EdgeTree;
let writes: Write[];
/** Respuestas a las próximas escrituras; sin ninguna, el central acepta. */
let replies: Reply[];

const withConnection = (over: Partial<ConnectionNode>) => {
  tree = { ...tree, connections: [{ ...connectionNode, ...over }] };
};
const json = ({ status = 200, body }: Reply) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  sessionStorage.clear();
  useConfigSession.setState({ operator: "Ana", key: "secreta" });
  edges = [summary("th-mp01")];
  tree = { edge: edges[0]!, connections: [connectionNode], orphan_devices: [] };
  writes = [];
  replies = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (path === "/api/config/session") return json({ body: { ok: true } });
      if (method === "GET") {
        return json({ body: path === "/api/config/edges" ? edges : tree });
      }
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      writes.push({ method, path, body });
      const code = body?.code ?? body?.edge_code ?? decodeURIComponent(path.split("/").at(-1)!);
      return json(
        replies.shift() ?? { body: method === "DELETE" ? { ok: true } : { code, revision: "r2" } }
      );
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderWorkspace(selectedEdge: string | undefined = "th-mp01") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onSelectEdge = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <ConfigWorkspace selectedEdge={selectedEdge} onSelectEdge={onSelectEdge} />
    </QueryClientProvider>
  );
  return { client, onSelectEdge };
}

async function openEditor(name: string) {
  const view = renderWorkspace();
  await userEvent.click(await screen.findByRole("button", { name: `Editar ${name}` }));
  return view;
}

const field = (label: string) => screen.getByLabelText(label);
/** `fireEvent` y no `type`: los textos llevan llaves y corchetes, que `type` interpreta. */
const fill = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));

describe("editar una conexión", () => {
  it("guarda solo lo modificado, con la revisión que se abrió", async () => {
    await openEditor("PLC-TH");
    fill("Dirección IP o nombre", "10.0.0.2");
    await press("Guardar");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: "/api/config/edges/th-mp01/connections/PLC-TH",
        body: { revision: "c1", metadata_patch: { transport: { host: "10.0.0.2" } } },
      },
    ]);
  });

  it("sin cambios no escribe nada", async () => {
    await openEditor("PLC-TH");
    await press("Guardar");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes).toEqual([]);
  });

  it.each([true, false])("el código y el driver no se editan (publicada: %s)", async (ever) => {
    withConnection({ ever_published: ever });
    await openEditor("PLC-TH");

    expect(field("Código")).toHaveAttribute("readonly");
    expect(field("Driver")).toBeDisabled();
    expect(Boolean(screen.queryByText(/elimine este registro y créelo de nuevo/i))).toBe(!ever);
  });

  it("no guarda un puerto inválido", async () => {
    await openEditor("PLC-TH");
    fill("Puerto", "70000");
    await press("Guardar");

    expect(await screen.findByText("Escriba un número entero entre 1 y 65535.")).toBeVisible();
    expect(writes).toEqual([]);
  });

  it("un dato que ya faltaba no impide cambiar el nombre", async () => {
    withConnection({ metadata_json: {} });
    await openEditor("PLC-TH");
    fill("Nombre", "PLC de planta");
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toEqual({ revision: "c1", name: "PLC de planta" });
  });

  it("muestra el terminador como texto y lo guarda como retorno de carro", async () => {
    withConnection({
      driver_type: "SerialAscii",
      metadata_json: {
        transport: { serial: { port: "COM3" } },
        frame: { terminator: "\n" },
        parser: { regex: "K\\*?" },
      },
    });
    await openEditor("PLC-TH");
    expect(field("Terminador")).toHaveValue("\\n");
    expect(field("Expresión regular")).toHaveValue("K\\*?");
    fill("Terminador", "\\r");
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toEqual({
      revision: "c1",
      metadata_patch: { frame: { terminator: "\r" } },
    });
  });
});

describe("editar como JSON", () => {
  it("un JSON inválido no se envía", async () => {
    await openEditor("PLC-TH");
    await press("Editar como JSON");
    fill("Configuración en JSON", "{ host: ");
    await press("Guardar");

    expect(await screen.findByText(/no es un JSON válido/i)).toBeVisible();
    expect(writes).toEqual([]);
  });

  it("parte de lo escrito en el formulario y envía el JSON completo", async () => {
    await openEditor("PLC-TH");
    fill("Dirección IP o nombre", "10.0.0.2");
    await press("Editar como JSON");
    const opened = JSON.parse((field("Configuración en JSON") as HTMLTextAreaElement).value);
    expect(opened).toEqual({
      transport: { host: "10.0.0.2", port: 102 },
      automations: [{ id: "x" }],
    });
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toEqual({ revision: "c1", metadata_json: opened });
  });
});

describe("desactivar y eliminar", () => {
  it("lo publicado se desactiva, no se elimina, y lo escrito se conserva", async () => {
    await openEditor("PLC-TH");
    expect(screen.queryByRole("button", { name: "Eliminar" })).not.toBeInTheDocument();
    fill("Nombre", "Otro");
    await press("Desactivar");

    expect(await screen.findByRole("button", { name: "Activar" })).toBeInTheDocument();
    expect(writes[0]!.body).toEqual({ revision: "c1", enabled: false });
    expect(field("Nombre")).toHaveValue("Otro");

    await press("Guardar");
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual({ revision: "r2", name: "Otro" });
  });

  it("lo que nunca se publicó se elimina, con confirmación", async () => {
    withConnection({ ever_published: false });
    await openEditor("PLC-TH");
    expect(screen.queryByRole("button", { name: "Desactivar" })).not.toBeInTheDocument();
    await press("Eliminar");
    expect(writes).toEqual([]);
    await userEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Eliminar" })
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes).toEqual([
      {
        method: "DELETE",
        path: "/api/config/edges/th-mp01/connections/PLC-TH?revision=c1",
        body: undefined,
      },
    ]);
  });
});

describe("cuando el central rechaza", () => {
  const stale = { status: 409, body: { code: "stale_revision", message: "La fila cambió." } };

  it("stale_revision conserva lo escrito, y al recargar suma los cambios del otro", async () => {
    replies = [stale];
    await openEditor("PLC-TH");
    fill("Dirección IP o nombre", "10.0.0.2");
    await press("Guardar");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Lo que usted escribió se conserva.");
    // El central no sabe que lo escrito se conserva: su texto pide rehacer el cambio.
    expect(alert).not.toHaveTextContent("La fila cambió.");
    expect(field("Dirección IP o nombre")).toHaveValue("10.0.0.2");

    withConnection({
      revision: "c9",
      name: "Renombrada",
      metadata_json: { transport: { host: "10.0.0.1", port: 1102 } },
    });
    await press("Cargar la versión actual");
    await waitFor(() => expect(field("Nombre")).toHaveValue("Renombrada"));
    expect(field("Puerto")).toHaveValue("1102");
    expect(field("Dirección IP o nombre")).toHaveValue("10.0.0.2");

    await press("Guardar");
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual({
      revision: "c9",
      metadata_patch: { transport: { host: "10.0.0.2" } },
    });
  });

  it("al recargar en JSON no se pisa lo que cambió el otro", async () => {
    replies = [stale];
    await openEditor("PLC-TH");
    await press("Editar como JSON");
    fill(
      "Configuración en JSON",
      JSON.stringify({ transport: { host: "10.0.0.2", port: 102 }, automations: [{ id: "x" }] })
    );
    await press("Guardar");
    await screen.findByRole("alert");
    withConnection({
      revision: "c9",
      metadata_json: { transport: { host: "10.0.0.1", port: 1102 }, automations: [{ id: "y" }] },
    });
    await press("Cargar la versión actual");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual({
      revision: "c9",
      metadata_json: { transport: { host: "10.0.0.2", port: 1102 }, automations: [{ id: "y" }] },
    });
  });

  /** Deja la lectura del árbol sin responder hasta que se llame a lo que devuelve. */
  function holdTree() {
    const answer = fetch;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (!init?.method && path !== "/api/config/edges") await held;
      return answer(path, init);
    });
    return release;
  }

  it.each([
    ["Editar como JSON", false],
    ["Volver al formulario", true],
  ])("mientras se recarga no se puede pulsar «%s»", async (name, inJson) => {
    replies = [stale];
    await openEditor("PLC-TH");
    if (inJson) await press("Editar como JSON");
    fill("Nombre", "Otro nombre");
    await press("Guardar");
    await screen.findByRole("alert");
    const release = holdTree();

    await press("Cargar la versión actual");

    expect(screen.getByRole("button", { name })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
  });

  /** Guarda, choca con otra persona y carga la versión de ella. */
  async function collide(theirs: Partial<ConnectionNode>) {
    replies = [stale];
    await press("Guardar");
    await screen.findByRole("alert");
    withConnection({ revision: "c9", ...theirs });
    await press("Cargar la versión actual");
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Cargar la versión actual" })
      ).not.toBeInTheDocument()
    );
  }
  const conflict = (name: string) => screen.findByRole("group", { name });
  const theirHost = { metadata_json: { transport: { host: "10.0.0.7", port: 102 } } };

  it.each([
    ["Usar el mío", "10.0.0.2", { metadata_patch: { transport: { host: "10.0.0.2" } } }],
    ["Dejar el del central", "10.0.0.7", null],
  ])("si ambos cambiaron el mismo campo hay que elegir: %s", async (choice, host, change) => {
    await openEditor("PLC-TH");
    fill("Dirección IP o nombre", "10.0.0.2");
    fill("Nombre", "Otro");
    await collide(theirHost);

    const item = await conflict("Dirección IP o nombre");
    expect(item).toHaveTextContent("10.0.0.7");
    expect(item).toHaveTextContent("10.0.0.2");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    fireEvent.submit(field("Nombre").closest("form")!);
    await userEvent.click(within(item).getByRole("button", { name: choice }));

    expect(item).not.toBeInTheDocument();
    expect(field("Dirección IP o nombre")).toHaveValue(host);
    await press("Guardar");
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual({ revision: "c9", name: "Otro", ...change });
  });

  it("si ambos hicieron el mismo cambio no pregunta", async () => {
    await openEditor("PLC-TH");
    fill("Dirección IP o nombre", "10.0.0.7");
    fill("Nombre", "Otro");
    await collide(theirHost);

    expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled();
    await press("Guardar");
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual({ revision: "c9", name: "Otro" });
  });

  it.each([
    ["Usar el mío", [{ id: "mio" }]],
    ["Dejar el del central", [{ id: "x" }, { id: "de otro" }]],
  ])("si ambos cambiaron las automatizaciones en JSON: %s", async (choice, automations) => {
    const transport = { host: "10.0.0.1", port: 102 };
    await openEditor("PLC-TH");
    await press("Editar como JSON");
    fill(
      "Configuración en JSON",
      JSON.stringify({ transport, automations: [{ id: "mio" }], nota: null })
    );
    await collide({ metadata_json: { transport, automations: [{ id: "x" }, { id: "de otro" }] } });

    const item = await conflict("automations");
    expect(item).toHaveTextContent("de otro");
    expect(item).toHaveTextContent("mio");
    expect(field("Configuración en JSON")).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    await userEvent.click(within(item).getByRole("button", { name: choice }));
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(2));
    // El null escrito por la persona se conserva.
    expect(writes[1]!.body).toEqual({
      revision: "c9",
      metadata_json: { transport, automations, nota: null },
    });
  });

  it("al descartar el JSON tras recargar, el formulario muestra lo del central", async () => {
    await openEditor("PLC-TH");
    fill("Dirección IP o nombre", "10.0.0.2");
    await press("Editar como JSON");
    await collide(theirHost);
    const item = await conflict("transport › host");
    await userEvent.click(within(item).getByRole("button", { name: "Usar el mío" }));
    await press("Descartar el JSON y volver al formulario");

    expect(field("Dirección IP o nombre")).toHaveValue("10.0.0.7");
  });

  it("si ya no existe lo dice", async () => {
    replies = [stale];
    await openEditor("PLC-TH");
    fill("Nombre", "Otro");
    await press("Guardar");
    await screen.findByRole("alert");
    tree = { ...tree, connections: [] };
    await press("Cargar la versión actual");

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("ya no existe"));
    expect(field("Nombre")).toHaveValue("Otro");
  });

  it("con la clave vencida permite desbloquear y reintentar sin perder lo escrito", async () => {
    replies = [{ status: 401, body: { code: "bad_key", message: "Clave incorrecta." } }];
    await openEditor("PLC-TH");
    fill("Nombre", "Otro");
    await press("Guardar");
    await userEvent.click(await screen.findByRole("button", { name: "Desbloquear" }));

    const dialog = await screen.findByRole("dialog", { name: "Desbloquear la edición" });
    await userEvent.type(within(dialog).getByLabelText("Su nombre"), "Ana");
    await userEvent.type(within(dialog).getByLabelText("Clave de edición"), "nueva");
    await userEvent.click(within(dialog).getByRole("button", { name: "Desbloquear" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    expect(field("Nombre")).toHaveValue("Otro");
    await press("Guardar");
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual({ revision: "c1", name: "Otro" });
  });
});

describe("editar un tag", () => {
  it("cambiar la posición conserva la condición y muestra el texto resultante", async () => {
    await openEditor("Temp");
    fill("Byte", "8040");
    expect(field("Dirección completa")).toHaveValue("v:8040:f32|valid=v:8336:i16=1");
    fill("Unidad", "");
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      method: "PATCH",
      path: "/api/config/edges/th-mp01/tags/tag_th_b01_temp",
      body: { revision: "t1", source: "v:8040:f32|valid=v:8336:i16=1", unit: null },
    });
  });

  it("la dirección también se escribe directamente y se comprueba", async () => {
    await openEditor("Temp");
    fill("Dirección completa", "db3:88.1:bool");
    expect(field("Byte")).toHaveValue("88.1");
    fill("Dirección completa", "x:1");
    expect(screen.queryByLabelText("Byte")).not.toBeInTheDocument();
    await press("Guardar");

    expect(await screen.findByText(/no tiene el formato de este driver/i)).toBeVisible();
    expect(writes).toEqual([]);
  });

  it("el modo y el intervalo van en metadata_patch", async () => {
    await openEditor("Temp");
    fill("Intervalo (ms)", "0");
    await press("Guardar");
    expect(await screen.findByText(/número entero mayor o igual a 1/i)).toBeVisible();
    fill("Intervalo (ms)", "5000");
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toEqual({ revision: "t1", metadata_patch: { interval_ms: 5000 } });
  });
});

describe("editar un equipo", () => {
  it("en Modbus RTU el esclavo se guarda en modbus.slave_id", async () => {
    withConnection({
      driver_type: "ModbusRTU",
      metadata_json: { serial: { port: "COM3" } },
      devices: [{ ...deviceNode, tags: [], metadata_json: { modbus: { slave_id: 1, extra: 2 } } }],
    });
    await openEditor("TH-B01");
    fill("Número de esclavo", "248");
    await press("Guardar");
    expect(await screen.findByText("Escriba un número entero entre 1 y 247.")).toBeVisible();
    fill("Número de esclavo", "7");
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.body).toEqual({
      revision: "d1",
      metadata_patch: { modbus: { slave_id: 7 } },
    });
  });

  it("en los demás drivers no se pide el esclavo", async () => {
    await openEditor("TH-B01");
    expect(screen.queryByLabelText("Número de esclavo")).not.toBeInTheDocument();
  });
});

describe("agregar equipo", () => {
  it("da de alta la balanza de 0022: conexión, equipo y tag, cada paso en el borrador", async () => {
    renderWorkspace();
    await userEvent.click(await screen.findByRole("button", { name: "Agregar equipo" }));
    await press("Crear una conexión nueva");

    await userEvent.selectOptions(field("Driver"), "SerialAscii");
    fill("Código", "CC-IN-BALATEST-01");
    expect(field("Nombre")).toHaveValue("CC-IN-BALATEST-01");
    fill("Puerto serie", "COM3");
    fill("Terminador", "\\r");
    await press("Guardar y seguir");

    expect(await screen.findByText(/paso 2 de 3/i)).toBeInTheDocument();
    fill("Código", "CC-IN-BALATEST-01");
    await press("Guardar y seguir");

    expect(await screen.findByText(/paso 3 de 3/i)).toBeInTheDocument();
    fill("Nombre", "Peso");
    expect(field("Código")).toHaveValue("tag_cc_in_balatest_01_peso");
    expect(field("Nombre canónico")).toHaveValue("PLANT_A.GEN.GEN.CC_IN_BALATEST01.PESO.PV");
    fill("Unidad", "g");
    await press("Guardar tag");

    expect(await screen.findByText(/tags agregados: Peso/i)).toBeInTheDocument();
    expect(field("Nombre")).toHaveValue("");
    await press("Terminar");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    expect(writes).toEqual([
      {
        method: "POST",
        path: "/api/config/edges/th-mp01/connections",
        body: {
          code: "CC-IN-BALATEST-01",
          name: "CC-IN-BALATEST-01",
          driver_type: "SerialAscii",
          metadata_json: {
            transport: {
              serial: { port: "COM3", baud_rate: 9600, data_bits: 8, stop_bits: 1, parity: "N" },
            },
            frame: { terminator: "\r" },
          },
        },
      },
      {
        method: "POST",
        path: "/api/config/edges/th-mp01/devices",
        body: {
          code: "CC-IN-BALATEST-01",
          name: "CC-IN-BALATEST-01",
          connection_code: "CC-IN-BALATEST-01",
          metadata_json: {},
        },
      },
      {
        method: "POST",
        path: "/api/config/edges/th-mp01/tags",
        body: {
          code: "tag_cc_in_balatest_01_peso",
          name: "Peso",
          device_code: "CC-IN-BALATEST-01",
          canonical: "PLANT_A.GEN.GEN.CC_IN_BALATEST01.PESO.PV",
          value_type: "string",
          source: "scale:compound",
          unit: "g",
          metadata_json: {
            update_mode: "on_message",
            pipeline: { trim: true, format: "{value} {unit}", extract: "scale:compound" },
          },
        },
      },
    ]);
  });

  it("sobre una conexión existente empieza por el equipo", async () => {
    renderWorkspace();
    await userEvent.click(await screen.findByRole("button", { name: "Agregar equipo" }));
    await press("Usar PLC-TH");
    fill("Código", "TH-B02");
    await press("Guardar y seguir");

    await screen.findByText(/paso 3 de 3/i);
    expect(writes[0]!.body).toMatchObject({ code: "TH-B02", connection_code: "PLC-TH" });
    fill("Nombre", "Temp");
    fill("Byte", "8044");
    expect(field("Tipo de valor")).toHaveValue("float");
    await press("Guardar tag");
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toMatchObject({ source: "v:8044:f32", device_code: "TH-B02" });
  });

  it("al cambiar de driver usa sus valores por defecto y conserva lo escrito", async () => {
    renderWorkspace();
    await userEvent.click(await screen.findByRole("button", { name: "Agregar equipo" }));
    await press("Crear una conexión nueva");
    expect(field("Puerto")).toHaveValue("102");
    fill("Dirección IP o nombre", "10.0.0.5");
    await userEvent.selectOptions(field("Driver"), "ModbusTCP");

    expect(field("Puerto")).toHaveValue("502");
    expect(field("Dirección IP o nombre")).toHaveValue("10.0.0.5");
  });

  it("un código repetido conserva lo escrito y muestra el motivo", async () => {
    replies = [{ status: 409, body: { code: "duplicate_code", message: "Ya existe TH-B01." } }];
    renderWorkspace();
    await userEvent.click(await screen.findByRole("button", { name: "Agregar equipo" }));
    await press("Usar PLC-TH");
    fill("Código", "TH-B01");
    await press("Guardar y seguir");

    expect(await screen.findByRole("alert")).toHaveTextContent("Ya existe TH-B01.");
    expect(field("Código")).toHaveValue("TH-B01");
  });

  it("desde un equipo se agrega un tag directamente", async () => {
    renderWorkspace();
    await userEvent.click(await screen.findByRole("button", { name: "Agregar tag a TH-B01" }));
    fill("Nombre", "Hum");
    await press("Guardar tag");

    expect(await screen.findByText(/no tiene el formato de este driver/i)).toBeVisible();
    expect(field("Código")).toHaveValue("tag_th_b01_hum");
    expect(writes).toEqual([]);
  });

  it("en un tag nuevo el JSON muestra los valores del formulario", async () => {
    renderWorkspace();
    await userEvent.click(await screen.findByRole("button", { name: "Agregar tag a TH-B01" }));
    expect(screen.getByRole("region", { name: "Configuración avanzada" })).toHaveTextContent(
      "automatizaciones"
    );
    await press("Editar como JSON");

    const text = (field("Configuración en JSON") as HTMLTextAreaElement).value;
    expect(JSON.parse(text)).toEqual({ update_mode: "polling", interval_ms: 1000 });
  });
});

describe("edges", () => {
  it("crea un edge y lo deja elegido", async () => {
    const { onSelectEdge } = renderWorkspace();
    await userEvent.click(await screen.findByRole("button", { name: "Agregar edge" }));
    expect(field("Sitio")).toHaveValue("plant-a");
    fill("Código", "edge-02");
    fill("Nombre", "Edge 2");
    await press("Guardar");

    await waitFor(() => expect(onSelectEdge).toHaveBeenCalledWith("edge-02"));
    expect(writes[0]).toEqual({
      method: "POST",
      path: "/api/config/edges",
      body: { site_code: "plant-a", edge_code: "edge-02", name: "Edge 2" },
    });
  });

  it("edita solo el nombre", async () => {
    await openEditor("th-mp01");
    expect(field("Código")).toHaveAttribute("readonly");
    expect(field("Sitio")).toHaveAttribute("readonly");
    fill("Nombre", "Planta baja");
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      method: "PATCH",
      path: "/api/config/edges/th-mp01",
      body: { revision: "e1", name: "Planta baja" },
    });
  });

  it("si el edge cambió, al recargar conserva el nombre escrito y usa la revisión nueva", async () => {
    replies = [{ status: 409, body: { code: "stale_revision", message: "Cambió." } }];
    await openEditor("th-mp01");
    fill("Nombre", "Planta baja");
    await press("Guardar");
    await screen.findByRole("alert");
    tree = { ...tree, edge: summary("th-mp01", { revision: "e5" }) };
    await press("Cargar la versión actual");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await press("Guardar");

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual({ revision: "e5", name: "Planta baja" });
  });
});

describe("nombre de edge en conflicto", () => {
  it("pide elegir entre el del central y el propio", async () => {
    replies = [{ status: 409, body: { code: "stale_revision", message: "Cambió." } }];
    await openEditor("th-mp01");
    fill("Nombre", "Mío");
    await press("Guardar");
    await screen.findByRole("alert");
    tree = { ...tree, edge: summary("th-mp01", { revision: "e5", name: "De otro" }) };
    await press("Cargar la versión actual");

    const item = await screen.findByRole("group", { name: "Nombre" });
    expect(item).toHaveTextContent("De otro");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    await userEvent.click(within(item).getByRole("button", { name: "Usar el mío" }));
    await press("Guardar");
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]!.body).toEqual({ revision: "e5", name: "Mío" });
  });
});

describe("cerrar el panel", () => {
  const closers: [string, () => Promise<void>][] = [
    ["Cancelar", () => press("Cancelar")],
    ["Escape", async () => void (await userEvent.keyboard("{Escape}"))],
    ["la X", () => press("Close")],
  ];

  it.each(closers)("con cambios sin guardar, %s pide confirmar", async (_name, close) => {
    await openEditor("PLC-TH");
    fill("Nombre", "Otro");
    await close();
    const ask = await screen.findByRole("alertdialog");
    await userEvent.click(within(ask).getByRole("button", { name: "Seguir editando" }));
    expect(field("Nombre")).toHaveValue("Otro");

    await close();
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Cerrar sin guardar",
      })
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(writes).toEqual([]);
  });

  it.each(closers)("sin cambios, %s cierra directamente", async (_name, close) => {
    await openEditor("PLC-TH");
    await close();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("también pide confirmar por el JSON, el driver y un edge nuevo", async () => {
    await openEditor("PLC-TH");
    await press("Editar como JSON");
    fill("Configuración en JSON", "{");
    await press("Cancelar");
    await userEvent.click(screen.getByRole("button", { name: "Cerrar sin guardar" }));

    await press("Agregar equipo");
    await press("Crear una conexión nueva");
    await userEvent.selectOptions(field("Driver"), "ModbusTCP");
    await press("Cancelar");
    await userEvent.click(screen.getByRole("button", { name: "Cerrar sin guardar" }));

    await press("Agregar edge");
    fill("Código", "e2");
    await press("Cancelar");
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  });

  it("un guardado que termina tarde no cierra otro panel", async () => {
    const { client } = await openEditor("PLC-TH");
    let finish = (_response: Response) => {};
    const respond = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((path, init) =>
      init?.method === "PATCH"
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : respond(path, init)
    );
    fill("Nombre", "Otro");
    await press("Guardar");
    await press("Cancelar");
    await userEvent.click(screen.getByRole("button", { name: "Cerrar sin guardar" }));
    await userEvent.click(screen.getByRole("button", { name: "Editar TH-B01" }));
    fill("Nombre", "Equipo");

    const refreshed = vi.spyOn(client, "invalidateQueries");
    finish(json({ body: { code: "PLC-TH", revision: "c2" } }));
    // El árbol se actualiza igual: el cambio sí se guardó.
    await waitFor(() => expect(refreshed).toHaveBeenCalled());
    expect(screen.getByRole("dialog", { name: "Editar TH-B01" })).toBeInTheDocument();
    expect(field("Nombre")).toHaveValue("Equipo");
  });
});

describe("el refresco cada 5 s", () => {
  it("sin edge en la URL no salta a otro cuando cambia el orden de la lista", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ConfigWorkspace selectedEdge={undefined} onSelectEdge={() => {}} />
      </QueryClientProvider>
    );
    await screen.findByRole("heading", { level: 2, name: "th-mp01" });
    edges = [summary("aaa"), ...edges];
    await client.invalidateQueries({ queryKey: ["config", "edges"] });

    const list = screen.getByRole("navigation", { name: "Edges" });
    await within(list).findByRole("button", { name: /aaa/ });
    expect(within(list).getByRole("button", { name: /th-mp01/ })).toHaveAttribute(
      "aria-current",
      "true"
    );
  });

  it("no pisa lo escrito ni la revisión del formulario abierto", async () => {
    const { client } = await openEditor("PLC-TH");
    fill("Nombre", "Escribiendo");
    withConnection({ revision: "c9", name: "De otro", metadata_json: {} });
    await client.invalidateQueries({ queryKey: ["config"] });

    expect(field("Nombre")).toHaveValue("Escribiendo");
    expect(field("Dirección IP o nombre")).toHaveValue("10.0.0.1");
    await press("Guardar");
    await waitFor(() => expect(writes).toHaveLength(1));
    // Con la revisión vieja el central rechaza, en vez de pisar el cambio del otro.
    expect(writes[0]!.body).toEqual({ revision: "c1", name: "Escribiendo" });
  });
});
