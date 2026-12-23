import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useConfigSession } from "@/store/config-session";
import {
  fakeCentral,
  press,
  renderWorkspace,
  summary,
  version,
  type Central,
} from "./publish-test-kit";

let central: Central;

beforeEach(() => {
  central = fakeCentral();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ROLLBACK = "/api/config/edges/th-mp01/rollback";

async function openHistory() {
  renderWorkspace();
  await press("Historial de versiones");
  const sheet = await screen.findByRole("dialog");
  await within(sheet).findAllByRole("listitem");
  return sheet;
}

const confirmDialog = () => screen.findByRole("alertdialog");
const confirm = () => screen.getByRole("button", { name: "Sí, volver" });

describe("historial de versiones", () => {
  it("lista las versiones con la vigente marcada, sin pedir clave", async () => {
    useConfigSession.setState({ operator: null, key: null });
    const sheet = await openHistory();

    const [current, previous, first] = within(sheet).getAllByRole("listitem");
    expect(current).toHaveTextContent("Versión 3");
    expect(current).toHaveTextContent("Vigente");
    expect(within(current!).queryByRole("button")).not.toBeInTheDocument();
    expect(previous).toHaveTextContent("Cambio de IP");
    expect(previous).toHaveTextContent("Ana");
    expect(first).toHaveTextContent("Configuración inicial");
  });

  it("volver atrás pide confirmación y aclara que el borrador se conserva", async () => {
    await openHistory();
    await press("Volver a la versión 2");

    const dialog = await confirmDialog();
    expect(dialog).toHaveTextContent("El borrador se conserva");
    expect(dialog).toHaveTextContent(
      "Se reiniciará el edge y todas sus conexiones se interrumpirán unos segundos"
    );
    expect(central.writes).toEqual([]);
    await press("Cancelar");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(central.writes).toEqual([]);

    await press("Volver a la versión 2");
    await userEvent.type(screen.getByLabelText("Comentario (opcional)"), "No arrancó");
    await userEvent.dblClick(confirm());

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(central.writes).toEqual([
      { path: ROLLBACK, body: { version: 2, expected_version: 3, comment: "No arrancó" } },
    ]);
  });

  it("version_changed recarga y pide confirmar de nuevo", async () => {
    central.replies.push({
      status: 409,
      body: { code: "version_changed", message: "Se publicó otra versión." },
    });
    const sheet = await openHistory();
    await press("Volver a la versión 2");
    central.versions = [version(4), ...central.versions];
    await userEvent.click(confirm());

    await waitFor(() => expect(sheet).toHaveTextContent("Versión 4"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(within(sheet).getByRole("alert")).toHaveTextContent("Se publicó otra versión.");
    expect(central.writes).toHaveLength(1);

    await press("Volver a la versión 2");
    await userEvent.click(confirm());
    await waitFor(() => expect(central.writes).toHaveLength(2));
    expect(central.writes[1]!.body).toEqual({ version: 2, expected_version: 4 });
  });

  it("busy deja la confirmación abierta para reintentar", async () => {
    central.replies.push({ status: 503, body: { code: "busy", message: "Espere unos segundos." } });
    await openHistory();
    await press("Volver a la versión 2");
    await userEvent.click(confirm());

    const dialog = await confirmDialog();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Espere unos segundos.");
    await userEvent.click(confirm());
    await waitFor(() => expect(central.writes).toHaveLength(2));
  });

  it.each([
    ["se acepta", { body: { version: 4, config_hash: "h4" } }],
    ["se rechaza", { status: 503, body: { code: "busy", message: "Espere unos segundos." } }],
  ])("mientras se vuelve no se puede cerrar; después %s", async (outcome, reply) => {
    let answer!: (value: typeof reply) => void;
    central.replies.push(new Promise((resolve) => (answer = resolve)));
    await openHistory();
    await press("Volver a la versión 2");
    const dialog = await confirmDialog();

    await userEvent.click(confirm());

    expect(within(dialog).getByRole("status")).toHaveTextContent("Volviendo a la versión 2…");
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    answer(reply);
    if (outcome === "se acepta") {
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    } else {
      expect(await within(dialog).findByRole("alert")).toHaveTextContent("Espere unos segundos.");
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    }
    expect(central.writes).toHaveLength(1);
  });

  it("tras version_changed no se puede volver hasta releer la lista", async () => {
    central.replies.push({
      status: 409,
      body: { code: "version_changed", message: "Se publicó otra versión." },
    });
    const sheet = await openHistory();
    await press("Volver a la versión 2");
    const answer = fetch;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.endsWith("/versions")) await held;
      return answer(path, init);
    });
    await userEvent.click(confirm());

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    const button = within(sheet).getByRole("button", { name: "Volver a la versión 2" });
    expect(button).toBeDisabled();
    release();
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("no ofrece recargar un registro ante un error que lo pediría en un formulario", async () => {
    central.replies.push({
      status: 409,
      body: { code: "stale_revision", message: "Cambió la fila." },
    });
    await openHistory();
    await press("Volver a la versión 2");
    await userEvent.click(confirm());

    expect(await screen.findByText("Cambió la fila.")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Cargar la versión actual" })
    ).not.toBeInTheDocument();
  });

  it("sin sesión pide desbloquear antes de volver", async () => {
    useConfigSession.setState({ operator: null, key: null });
    await openHistory();
    await press("Volver a la versión 2");
    await userEvent.click(confirm());

    expect(screen.getByRole("dialog", { name: "Desbloquear la edición" })).toBeInTheDocument();
    expect(central.writes).toEqual([]);
  });
});

describe("una versión que no se aplicó", () => {
  it("ofrece volver a la anterior, con confirmación", async () => {
    central.edge = { ...summary, apply_state: "not_applied" };
    renderWorkspace();
    await press("Volver a la versión anterior");

    expect(await confirmDialog()).toHaveTextContent("¿Volver a la versión 2?");
    expect(central.writes).toEqual([]);
    await userEvent.click(confirm());

    await waitFor(() => expect(central.writes).toHaveLength(1));
    expect(central.writes[0]!.body).toEqual({ version: 2, expected_version: 3 });
  });

  it("si se cancela, la confirmación no vuelve a abrirse sola", async () => {
    central.edge = { ...summary, apply_state: "not_applied" };
    renderWorkspace();
    await press("Volver a la versión anterior");
    await confirmDialog();
    await press("Cancelar");

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  const rollbackTo = (n: number, source: number, config_hash: string) =>
    version(n, { kind: "rollback", source_version: source, config_hash });

  it.each([
    [
      "si la vuelta atrás tampoco aplicó, no propone la que falló",
      [rollbackTo(4, 2, "h2"), version(3), version(2), version(1)],
      1,
    ],
    [
      "si vuelve sobre otra vuelta atrás, mira desde la original",
      [rollbackTo(5, 4, "h2"), rollbackTo(4, 2, "h2"), version(3), version(2), version(1)],
      1,
    ],
    [
      "salta las que tienen la misma configuración",
      [version(3), version(2, { config_hash: "h3" }), version(1)],
      1,
    ],
  ])("%s", async (_name, list, proposed) => {
    central.edge = { ...summary, apply_state: "not_applied" };
    central.versions = list;
    renderWorkspace();
    await press("Volver a la versión anterior");

    expect(await confirmDialog()).toHaveTextContent(`¿Volver a la versión ${proposed}?`);
  });

  it.each([
    ["una sola versión", [version(1)]],
    ["una vuelta a la primera", [rollbackTo(3, 1, "h1"), version(2), version(1)]],
  ])("con %s dice que no hay a cuál volver", async (_name, list) => {
    central.edge = { ...summary, apply_state: "not_applied" };
    central.versions = list;
    renderWorkspace();
    await press("Volver a la versión anterior");

    const sheet = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(sheet).toHaveTextContent("No hay una versión anterior a la que volver.")
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("con el edge al día no se ofrece", async () => {
    renderWorkspace();
    await screen.findByRole("button", { name: "Historial de versiones" });

    expect(
      screen.queryByRole("button", { name: "Volver a la versión anterior" })
    ).not.toBeInTheDocument();
  });
});

describe("mientras se aplica", () => {
  const treeReads = () =>
    central.gets.filter((path) => path === "/api/config/edges/th-mp01").length;

  it.each([
    ["applying", 3],
    ["applied", 1],
  ] as const)("con estado %s, en 4 s se lee el árbol %i veces", async (apply_state, reads) => {
    vi.useFakeTimers();
    central.edge = { ...summary, apply_state };
    renderWorkspace();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(treeReads()).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(4100));

    expect(treeReads()).toBe(reads);
  });
});
