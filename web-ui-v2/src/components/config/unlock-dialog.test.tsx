import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/lib/i18n";
import { UnlockDialog } from "./unlock-dialog";
import { useConfigSession } from "@/store/config-session";

function respond(body: unknown, status = 200) {
  const mock = vi.fn(async (_path: string, _init?: RequestInit) => {
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

async function submit(operator: string, key: string) {
  await userEvent.type(screen.getByLabelText("Su nombre"), operator);
  await userEvent.type(screen.getByLabelText("Clave de edición"), key);
  await userEvent.click(screen.getByRole("button", { name: "Desbloquear" }));
}

beforeEach(() => {
  useConfigSession.getState().lock();
  sessionStorage.clear();
});

describe("UnlockDialog", () => {
  it("no permite enviar sin nombre y clave", async () => {
    render(<UnlockDialog open onOpenChange={() => {}} />);
    const button = screen.getByRole("button", { name: "Desbloquear" });

    expect(button).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Su nombre"), "   ");
    await userEvent.type(screen.getByLabelText("Clave de edición"), "secreta");

    expect(button).toBeDisabled();
    expect(screen.getByLabelText("Clave de edición")).toHaveAttribute("type", "password");
  });

  it("con la clave correcta abre la sesión y se cierra", async () => {
    respond({ ok: true });
    const onOpenChange = vi.fn();
    render(<UnlockDialog open onOpenChange={onOpenChange} />);

    await submit("  Muñoz ", "secreta");

    expect(useConfigSession.getState()).toMatchObject({ operator: "Muñoz", key: "secreta" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it.each([
    [401, "bad_key", "La clave no coincide con la del central.", "Clave incorrecta"],
    [503, "edit_disabled", "El central no tiene CENTRAL_CONFIG_EDIT_KEY.", "Edición deshabilitada"],
    [500, "internal", "Falló la base de datos.", "No se pudo comprobar la clave"],
  ])(
    "ante un %i muestra el título y el mensaje del servidor",
    async (status, code, message, title) => {
      respond({ code, message }, status);
      const onOpenChange = vi.fn();
      render(<UnlockDialog open onOpenChange={onOpenChange} />);

      await submit("Ana", "secreta");

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(title);
      expect(alert).toHaveTextContent(message);
      expect(alert).not.toHaveTextContent("secreta");
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(useConfigSession.getState().key).toBeNull();
    }
  );

  it("si no hay respuesta del central lo dice sin mostrar el error técnico", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("detalle secreta");
      })
    );
    render(<UnlockDialog open onOpenChange={() => {}} />);

    await submit("Ana", "secreta");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No se pudo contactar al central");
    expect(alert).not.toHaveTextContent("detalle");
  });

  it.each(["contraseña", "“clave”", "clave\u200b"])(
    "con la clave «%s» avisa del carácter y no la envía",
    async (key) => {
      const fetch = respond({ ok: true });
      render(<UnlockDialog open onOpenChange={() => {}} />);

      await submit("Muñoz", key);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "La clave tiene un carácter no permitido"
      );
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it("al reabrirse no conserva la clave escrita", async () => {
    const { rerender } = render(<UnlockDialog open onOpenChange={() => {}} />);
    await userEvent.type(screen.getByLabelText("Clave de edición"), "secreta");

    rerender(<UnlockDialog open={false} onOpenChange={() => {}} />);
    rerender(<UnlockDialog open onOpenChange={() => {}} />);

    expect(screen.getByLabelText("Clave de edición")).toHaveValue("");
  });
});
