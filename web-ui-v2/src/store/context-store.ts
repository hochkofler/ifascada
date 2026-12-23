import { create } from "zustand";
import { contextFromSearch } from "./context-url";

type OperationalContextStore = {
  site: string;
  line: string;
  area: string;
  cell: string;
  edge: string;
  setSite: (v: string) => void;
  setLine: (v: string) => void;
  setArea: (v: string) => void;
  setCell: (v: string) => void;
  setEdge: (v: string) => void;
};

/**
 * El estado inicial sale de la URL, y se lee ACA, de forma sincronica, antes del primer render.
 * Si se hidratara despues con un efecto, la ContextBar veria cambiar el sitio y -- con razon --
 * limpiaria la linea/area/celda/edge que acababan de llegar en el link.
 */
const fromUrl =
  typeof window === "undefined"
    ? {}
    : contextFromSearch(window.location.search, window.location.pathname);

export const useOperationalContextStore = create<OperationalContextStore>((set) => ({
  site: fromUrl.site ?? "plant-a",
  line: fromUrl.line ?? "",
  area: fromUrl.area ?? "",
  cell: fromUrl.cell ?? "",
  edge: fromUrl.edge ?? "",
  setSite: (site) => set({ site }),
  setLine: (line) => set({ line }),
  setArea: (area) => set({ area }),
  setCell: (cell) => set({ cell }),
  setEdge: (edge) => set({ edge }),
}));
