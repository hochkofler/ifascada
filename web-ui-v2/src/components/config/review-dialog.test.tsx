import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useConfigSession } from "@/store/config-session";
import {
  fakeCentral,
  press,
  renderWorkspace,
  review,
  summary,
  type Central,
} from "./publish-test-kit";

let central: Central;

beforeEach(() => {
  central = fakeCentral();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const PUBLISH = "/api/config/edges/th-mp01/publish";
const WARNING = "Se reiniciará el edge y todas sus conexiones se interrumpirán unos segundos";

async function openReview() {
  renderWorkspace();
  await press("Revisar y aplicar");
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(WARNING, { exact: false });
  await within(dialog).findAllByRole("heading", { level: 3 });
  return dialog;
}

const apply = () => screen.getByRole("button", { name: "Aplicar" });
const comment = () => screen.getByLabelText("Comentario (opcional)");
const change = (name: RegExp) => screen.getByRole("group", { name });
const recheck = () => screen.getByRole("checkbox", { name: "Revisé los cambios nuevos" });
const reviews = () => central.gets.filter((path) => path.endsWith("/review")).length;
const failure = (status: number, code: string, extra: object = {}) => ({
  status,
  body: { code, message: `mensaje de ${code}`, ...extra },
});

describe("lo que muestra la revisión", () => {
  it("por elemento: código, tipo de cambio y los valores anterior y nuevo", async () => {
    await openReview();

    const connection = change(/PLC-TH/);
    expect(connection).toHaveTextContent("Conexión");
    expect(connection).toHaveTextContent("Cambio");
    expect(connection).toHaveTextContent("Dirección IP o nombre");
    expect(connection).toHaveTextContent(/Antes\s*10\.0\.0\.1/);
    expect(connection).toHaveTextContent(/Después\s*10\.0\.0\.2/);
    const tag = change(/tag_temp/);
    expect(tag).toHaveTextContent("Alta");
    expect(tag).toHaveTextContent("v:8036:f32");
    expect(tag).not.toHaveTextContent("Antes");
  });

  it("los caracteres de control quedan visibles y el JSON se lee en varias líneas", async () => {
    central.review = {
      ...review,
      changes: [
        {
          entity: "connection",
          code: "BALANZA",
          kind: "changed",
          fields: [
            { path: "transport.frame.terminator", before: "\\r", after: "\r\n" },
            { path: "enabled", before: true, after: false },
            { path: "transport.otro", before: null, after: [{ id: 1 }] },
            { path: "unit", before: "null", after: "" },
            { path: "max_retries", before: "null", after: 3 },
          ],
        },
        { entity: "device", code: "TH-B09", kind: "removed", fields: [] },
      ],
    };
    const dialog = await openReview();

    const shown = [...dialog.querySelectorAll("pre")].map((pre) => pre.textContent);
    expect(shown).toEqual([
      "\\\\r",
      "\\r\\n",
      "Sí",
      "No",
      "(no está)",
      '[\n  {\n    "id": 1\n  }\n]',
      "vacío (null)",
      "(vacío)",
      "sin límite",
      "3",
    ]);
    expect(change(/BALANZA/)).toHaveTextContent("transport › frame › terminator");
    expect(change(/TH-B09/)).toHaveTextContent("Baja");
  });

  it("cuenta los cambios en singular y plural", async () => {
    central.review = { ...review, changes: review.changes.slice(0, 1) };
    const dialog = await openReview();

    expect(dialog).toHaveTextContent("1 cambio");
    expect(dialog).not.toHaveTextContent("1 cambios");
  });

  it("avisa del reinicio y, con el edge apagado, que lo tomará al encender", async () => {
    central.edge = { ...summary, online: false };
    const dialog = await openReview();

    expect(dialog).toHaveTextContent("El edge está apagado: tomará el cambio cuando encienda.");
    expect(apply()).toBeEnabled();
  });

  it("sin cambios no deja aplicar", async () => {
    central.review = { ...review, changes: [] };
    renderWorkspace();
    await press("Revisar y aplicar");

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveTextContent("No hay cambios para aplicar."));
    expect(apply()).toBeDisabled();
  });

  it("si no se puede cargar lo dice y deja reintentar", async () => {
    central.review = {} as Central["review"];
    renderWorkspace();
    await press("Revisar y aplicar");

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "No se pudieron cargar los cambios"
    );
    expect(apply()).toBeDisabled();

    central.review = review;
    await press("Reintentar");
    await waitFor(() => expect(apply()).toBeEnabled());
  });
});

describe("avisos que impiden aplicar", () => {
  const issues = [
    { entity: "connection", code: "PLC-TH", field: "transport.host", message: "Falta la IP." },
    { entity: "tag", code: "tag_temp", field: "source", message: "Dirección no válida." },
    { entity: "automation", code: "A1", field: "trigger", message: "Automatización rota." },
  ];

  it.each([
    ["PLC-TH", "Editar PLC de sala"],
    ["tag_temp", "Editar Temperatura sala"],
  ])("«Aplicar» deshabilitado y el aviso de %s abre su elemento", async (code, title) => {
    central.review = { ...review, issues };
    await openReview();

    expect(apply()).toBeDisabled();
    await press(`Abrir ${code}`);

    expect(await screen.findByRole("dialog", { name: title })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aplicar" })).not.toBeInTheDocument();
    expect(central.writes).toEqual([]);
  });

  it("una automatización se informa sin botón para abrirla", async () => {
    central.review = { ...review, issues };
    const dialog = await openReview();

    expect(dialog).toHaveTextContent("Automatización rota.");
    expect(screen.queryByRole("button", { name: "Abrir A1" })).not.toBeInTheDocument();
  });

  it("los avisos que llegan al publicar también se muestran y bloquean", async () => {
    central.replies.push(failure(422, "invalid_draft", { issues }));
    const dialog = await openReview();

    await userEvent.click(apply());

    await waitFor(() => expect(dialog).toHaveTextContent("Falta la IP."));
    expect(screen.getByRole("button", { name: "Abrir PLC-TH" })).toBeInTheDocument();
    expect(apply()).toBeDisabled();
  });
});

describe("pesos simulados", () => {
  const box = () => screen.getByRole("checkbox", { name: /simulados/ });

  it("nombra las conexiones y exige confirmarlo antes de aplicar", async () => {
    central.review = { ...review, simulated: ["BAL-1", "BAL-2"] };
    const dialog = await openReview();

    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Las conexiones BAL-1, BAL-2 informarán pesos SIMULADOS, no los de la balanza."
    );
    expect(apply()).toBeDisabled();
    await userEvent.click(box());
    await userEvent.click(apply());

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(central.writes).toHaveLength(1);
  });

  it("la confirmación no vale para otra revisión", async () => {
    central.review = { ...review, simulated: ["BAL-1"] };
    central.replies.push(failure(409, "draft_changed"));
    await openReview();
    await userEvent.click(box());
    central.review = { ...review, draft_hash: "hash-2", simulated: ["BAL-1", "BAL-2"] };
    await userEvent.click(apply());

    await waitFor(() => expect(reviews()).toBe(2));
    await waitFor(() => expect(box()).not.toBeChecked());
    await userEvent.click(recheck());
    expect(apply()).toBeDisabled();
    await userEvent.click(box());
    expect(apply()).toBeEnabled();
  });

  it("sin conexiones simuladas no aparece", async () => {
    const dialog = await openReview();

    expect(dialog).not.toHaveTextContent("SIMULADOS");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});

describe("aplicar", () => {
  it("envía el hash revisado y el comentario, y cierra", async () => {
    await openReview();

    await userEvent.type(comment(), "  IP nueva ");
    await userEvent.click(apply());

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(central.writes).toEqual([
      {
        path: PUBLISH,
        body: {
          draft_hash: "hash-1",
          base_version: 3,
          comment: "IP nueva",
          confirm_drivers: false,
        },
      },
    ]);
  });

  it("un doble clic envía una sola petición", async () => {
    let answer!: (reply: { body: unknown }) => void;
    central.replies.push(new Promise((resolve) => (answer = resolve)));
    await openReview();

    await userEvent.dblClick(apply());
    await userEvent.click(apply());

    expect(central.writes).toEqual([
      { path: PUBLISH, body: { draft_hash: "hash-1", base_version: 3, confirm_drivers: false } },
    ]);
    answer({ body: { version: 4, config_hash: "h4" } });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("el segundo clic de un doble clic no aplica (el primero abrió la revisión)", async () => {
    await openReview();

    fireEvent.click(apply(), { detail: 2 });

    expect(central.writes).toEqual([]);
  });

  it("al abrir, el foco no queda sobre «Aplicar»", async () => {
    const dialog = await openReview();

    expect(dialog).toHaveFocus();
  });

  it("draft_changed recarga la revisión y pide confirmar de nuevo", async () => {
    central.replies.push(failure(409, "draft_changed"));
    const dialog = await openReview();
    await userEvent.type(comment(), "IP nueva");
    central.review = { ...review, draft_hash: "hash-2" };

    await userEvent.click(apply());

    await waitFor(() => expect(reviews()).toBe(2));
    expect(dialog).toHaveTextContent("La configuración cambió mientras la revisaba");
    expect(comment()).toHaveValue("IP nueva");
    await waitFor(() => expect(recheck()).toBeInTheDocument());
    // El botón queda en el mismo lugar: un clic impaciente no publica lo que no se leyó.
    expect(apply()).toBeDisabled();
    await userEvent.click(apply());
    expect(central.writes).toHaveLength(1);

    await userEvent.click(recheck());
    await userEvent.click(apply());

    await waitFor(() => expect(central.writes).toHaveLength(2));
    expect(central.writes[1]!.body).toEqual({
      draft_hash: "hash-2",
      base_version: 3,
      comment: "IP nueva",
      confirm_drivers: false,
    });
  });

  it("version_changed exige releer aunque el borrador sea el mismo", async () => {
    central.replies.push(failure(409, "draft_changed"), failure(409, "version_changed"));
    const dialog = await openReview();
    await userEvent.click(apply());
    await waitFor(() => expect(reviews()).toBe(2));
    await userEvent.click(recheck());
    central.review = { ...review, base_version: 4 };

    await userEvent.click(apply());

    await waitFor(() => expect(reviews()).toBe(3));
    expect(dialog).toHaveTextContent("La configuración cambió mientras la revisaba");
    expect(dialog).not.toHaveTextContent("mensaje de version_changed");
    expect(recheck()).not.toBeChecked();
    expect(apply()).toBeDisabled();

    await userEvent.click(recheck());
    await userEvent.click(apply());

    await waitFor(() => expect(central.writes).toHaveLength(3));
    expect(central.writes[2]!.body).toEqual({
      draft_hash: "hash-1",
      base_version: 4,
      confirm_drivers: false,
    });
  });

  it("la casilla marcada mientras se recarga no vale para la revisión que llega", async () => {
    central.replies.push(failure(409, "version_changed"));
    await openReview();
    const release = central.holdReview();
    central.review = { ...review, base_version: 4 };
    await userEvent.click(apply());
    await userEvent.click(await screen.findByRole("checkbox"));
    release();

    await waitFor(() => expect(recheck()).not.toBeChecked());
    expect(apply()).toBeDisabled();
  });

  it("un edge sin versiones se publica con base_version null", async () => {
    central.review = { ...review, base_version: null };
    await openReview();

    await userEvent.click(apply());

    await waitFor(() => expect(central.writes).toHaveLength(1));
    expect(central.writes[0]!.body).toHaveProperty("base_version", null);
  });

  it("confirm_drivers nombra el driver y exige marcar la casilla", async () => {
    central.replies.push(failure(409, "confirm_drivers", { drivers: ["S7"] }));
    await openReview();

    await userEvent.click(apply());

    const box = await screen.findByRole("checkbox", { name: /Siemens S7/ });
    expect(apply()).toBeDisabled();
    await userEvent.click(box);
    await userEvent.click(apply());

    await waitFor(() => expect(central.writes).toHaveLength(2));
    expect(central.writes[1]!.body).toEqual({
      draft_hash: "hash-1",
      base_version: 3,
      confirm_drivers: true,
    });
  });

  it("la confirmación del driver no vale para otra revisión", async () => {
    central.replies.push(
      failure(409, "confirm_drivers", { drivers: ["S7"] }),
      failure(409, "draft_changed")
    );
    await openReview();
    await userEvent.click(apply());
    await userEvent.click(await screen.findByRole("checkbox"));
    central.review = { ...review, draft_hash: "hash-2" };
    await userEvent.click(apply());
    await waitFor(() => expect(reviews()).toBe(2));

    expect(screen.queryByRole("checkbox", { name: /Siemens/ })).not.toBeInTheDocument();
    await userEvent.click(recheck());
    await userEvent.click(apply());

    await waitFor(() => expect(central.writes).toHaveLength(3));
    expect(central.writes[2]!.body).toEqual({
      draft_hash: "hash-2",
      base_version: 3,
      confirm_drivers: false,
    });
  });

  it("una segunda draft_changed pide marcar la casilla otra vez", async () => {
    central.replies.push(failure(409, "draft_changed"), failure(409, "draft_changed"));
    await openReview();
    central.review = { ...review, draft_hash: "hash-2" };
    await userEvent.click(apply());
    await waitFor(() => expect(recheck()).toBeInTheDocument());
    await userEvent.click(recheck());
    central.review = { ...review, draft_hash: "hash-3" };
    await userEvent.click(apply());

    await waitFor(() => expect(reviews()).toBe(3));
    await waitFor(() => expect(recheck()).not.toBeChecked());
    expect(apply()).toBeDisabled();
  });

  it.each([
    ["confirm_drivers", 409, "el driver que usa esta configuración"],
    ["unsupported_driver", 422, "no tiene un driver que usa esta configuración"],
  ])("%s sin la lista de drivers se explica igual", async (code, status, text) => {
    central.replies.push(failure(status, code));
    const dialog = await openReview();

    await userEvent.click(apply());

    await waitFor(() => expect(dialog).toHaveTextContent(text));
    expect(dialog).not.toHaveTextContent("config.review");
  });

  it.each([
    ["se acepta", { body: { version: 4, config_hash: "h4" } }],
    ["se rechaza", failure(503, "busy")],
  ])("mientras se aplica no se puede cerrar; después %s", async (outcome, reply) => {
    let answer!: (value: typeof reply) => void;
    central.replies.push(new Promise((resolve) => (answer = resolve)));
    const dialog = await openReview();

    await userEvent.click(apply());

    expect(within(dialog).getByRole("status")).toHaveTextContent("Aplicando…");
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    answer(reply);
    if (outcome === "se acepta") {
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    } else {
      expect(await within(dialog).findByRole("alert")).toHaveTextContent("mensaje de busy");
      expect(within(dialog).queryByRole("status")).not.toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    }
    expect(central.writes).toHaveLength(1);
  });

  it("unsupported_driver nombra los drivers y no deja aplicar", async () => {
    central.replies.push(failure(422, "unsupported_driver", { drivers: ["S7", "ModbusTCP"] }));
    const dialog = await openReview();

    await userEvent.click(apply());

    await waitFor(() => expect(dialog).toHaveTextContent("Siemens S7, Modbus TCP"));
    expect(dialog).toHaveTextContent("mensaje de unsupported_driver");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(apply()).toBeDisabled();
  });

  it.each([
    ["busy", 503, "No se pudo aplicar"],
    ["edit_disabled", 503, "Edición deshabilitada"],
    ["nothing_to_publish", 409, "No se pudo aplicar"],
  ])("%s muestra el motivo y se puede reintentar", async (code, status, title) => {
    central.replies.push(failure(status, code));
    const dialog = await openReview();

    await userEvent.click(apply());

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(title);
    expect(alert).toHaveTextContent(`mensaje de ${code}`);
    await waitFor(() => expect(apply()).toBeEnabled());
    await userEvent.click(apply());
    await waitFor(() => expect(central.writes).toHaveLength(2));
  });

  it("401 bloquea, conserva el comentario y no publica solo al desbloquear", async () => {
    central.replies.push(failure(401, "unauthorized"));
    const dialog = await openReview();
    await userEvent.type(comment(), "IP nueva");
    await userEvent.click(apply());

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "La clave de edición ya no es válida. Lo que escribió se conserva: desbloquee y vuelva a aplicar."
    );
    expect(useConfigSession.getState().key).toBeNull();
    await press("Desbloquear");
    await userEvent.type(screen.getByLabelText("Su nombre"), "Ana");
    await userEvent.type(screen.getByLabelText("Clave de edición"), "nueva");
    await userEvent.click(screen.getByRole("button", { name: "Desbloquear" }));

    await waitFor(() => expect(useConfigSession.getState().key).toBe("nueva"));
    expect(comment()).toHaveValue("IP nueva");
    expect(central.writes).toHaveLength(1);
    await userEvent.click(apply());
    await waitFor(() => expect(central.writes).toHaveLength(2));
  });

  it("sin sesión pide desbloquear sin enviar nada", async () => {
    await openReview();
    useConfigSession.setState({ operator: null, key: null });

    await userEvent.click(apply());

    expect(screen.getByRole("dialog", { name: "Desbloquear la edición" })).toBeInTheDocument();
    expect(central.writes).toEqual([]);
  });
});
