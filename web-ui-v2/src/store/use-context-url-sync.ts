import { useEffect } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useOperationalContextStore } from "./context-store";
import { CONTEXT_KEYS, mergeContextIntoSearch } from "./context-url";

/**
 * Mantiene la URL al dia con el contexto del store. Se monta una sola vez, en el layout.
 *
 * Depende tambien del pathname: los links del menu no llevan search params, asi que al cambiar
 * de pagina la URL llega sin contexto y hay que volver a escribirlo. `replace` para no llenar el
 * historial del navegador con un paso por cada select tocado.
 */
export function useContextUrlSync(): void {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  const { site, line, area, cell, edge } = useOperationalContextStore();

  useEffect(() => {
    const ctx = { site, line, area, cell, edge };
    const inSync = CONTEXT_KEYS.every((key) => String(search[key] ?? "") === ctx[key]);
    if (inSync) return;
    void navigate({
      to: ".",
      replace: true,
      search: (prev: Record<string, unknown>) => mergeContextIntoSearch(prev, ctx),
    });
  }, [navigate, pathname, search, site, line, area, cell, edge]);
}
