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
