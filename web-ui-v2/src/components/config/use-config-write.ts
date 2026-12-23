import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useConfigSession } from "@/store/config-session";

/**
 * Ejecuta las escrituras de un formulario. Devuelve `null` si no se pudo; lo escrito no se toca,
 * así que alcanza con desbloquear o corregir y volver a guardar. También es `null` si el formulario
 * ya se cerró: lo que siguiera (cerrar, pasar de paso) caería sobre otro panel.
 */
export function useConfigWrite(onLocked: () => void) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run<T>(action: () => Promise<T>): Promise<T | null> {
    setBusy(true);
    setFailure(null);
    try {
      return await action();
    } catch (error) {
      setFailure(error);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function write<T>(action: () => Promise<T>): Promise<T | null> {
    if (useConfigSession.getState().key === null) {
      onLocked();
      return null;
    }
    const result = await run(action);
    if (result !== null) void queryClient.invalidateQueries({ queryKey: ["config"] });
    return mounted.current ? result : null;
  }

  return { busy, failure, run, write };
}
