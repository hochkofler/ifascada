import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { configApi } from "@/lib/config-client";

type ConfigSession = {
  operator: string | null;
  key: string | null;
  /** Comprueba la clave con central y recien entonces la guarda. Rechaza si no sirve. */
  unlock: (operator: string, key: string) => Promise<void>;
  lock: () => void;
};

/** Nombre y clave de edición, hasta cerrar la pestaña (sessionStorage). */
export const useConfigSession = create<ConfigSession>()(
  persist(
    (set) => ({
      operator: null,
      key: null,
      unlock: async (operator, key) => {
        await configApi.checkSession(operator, key);
        set({ operator, key });
      },
      lock: () => set({ operator: null, key: null }),
    }),
    {
      name: "ifascada-config-session",
      storage: createJSONStorage(() => sessionStorage),
      partialize: ({ operator, key }) => ({ operator, key }),
    }
  )
);
