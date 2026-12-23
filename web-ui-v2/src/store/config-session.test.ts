import { describe, it, expect, vi, beforeEach } from "vitest";
import { useConfigSession } from "./config-session";

const STORAGE_KEY = "ifascada-config-session";

function respond(body: unknown, status = 200) {
  const mock = vi.fn(async (_path: string, _init?: RequestInit) => {
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

beforeEach(() => {
  useConfigSession.getState().lock();
  sessionStorage.clear();
});

describe("useConfigSession", () => {
  it("unlock comprueba la clave y la guarda en sessionStorage", async () => {
    const mock = respond({ ok: true });

    await useConfigSession.getState().unlock("Muñoz", "secreta");

    expect(mock.mock.calls[0][0]).toBe("/api/config/session");
    expect(mock.mock.calls[0][1]?.method).toBe("POST");
    expect(mock.mock.calls[0][1]?.headers).toMatchObject({
      "x-config-key": "secreta",
      "x-config-operator": "Mu%C3%B1oz",
    });
    expect(useConfigSession.getState()).toMatchObject({ operator: "Muñoz", key: "secreta" });
    expect(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null").state).toEqual({
      operator: "Muñoz",
      key: "secreta",
    });
  });

  it("unlock no guarda nada si el central responde 401", async () => {
    respond({ code: "bad_key", message: "Clave incorrecta" }, 401);

    await expect(useConfigSession.getState().unlock("Ana", "mala")).rejects.toMatchObject({
      status: 401,
    });

    expect(useConfigSession.getState()).toMatchObject({ operator: null, key: null });
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("lock borra el nombre y la clave", async () => {
    respond({ ok: true });
    await useConfigSession.getState().unlock("Ana", "secreta");

    useConfigSession.getState().lock();

    expect(useConfigSession.getState()).toMatchObject({ operator: null, key: null });
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toContain("secreta");
  });

  it("recupera la sesión guardada en la pestaña", async () => {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ state: { operator: "Ana", key: "secreta" }, version: 0 })
    );

    vi.resetModules();
    const fresh = await import("./config-session");

    expect(fresh.useConfigSession.getState()).toMatchObject({ operator: "Ana", key: "secreta" });
  });
});
