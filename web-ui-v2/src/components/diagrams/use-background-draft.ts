import { useEffect, useState } from "react";
import { BACKGROUND_TYPES, MAX_BACKGROUND_BYTES } from "@/lib/diagrams-api";
import { canvasHeightFor } from "./diagram-model";

/** Imagen elegida y aun no guardada; `file: null` es "quitar la que habia". */
export interface BackgroundDraft {
  file: File | null;
  url: string | null;
}

async function imageHeight(url: string): Promise<number> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return canvasHeightFor(img.naturalWidth, img.naturalHeight);
}

/** El fondo se sube recien al guardar, para que Cancelar tambien lo descarte. */
export function useBackgroundDraft() {
  const [draft, setDraft] = useState<BackgroundDraft | null>(null);

  useEffect(() => {
    const url = draft?.url;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [draft]);

  /** Devuelve el alto de lienzo para esa imagen, o `null` si no sirve. */
  const choose = async (file: File): Promise<number | null> => {
    if (!BACKGROUND_TYPES.includes(file.type) || file.size > MAX_BACKGROUND_BYTES) return null;
    const url = URL.createObjectURL(file);
    try {
      const height = await imageHeight(url);
      setDraft({ file, url });
      return height;
    } catch {
      URL.revokeObjectURL(url);
      return null;
    }
  };

  return {
    draft,
    choose,
    remove: () => {
      setDraft({ file: null, url: null });
    },
    reset: () => {
      setDraft(null);
    },
  };
}
