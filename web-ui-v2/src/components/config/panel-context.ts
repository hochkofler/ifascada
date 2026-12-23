import { createContext, useContext, useEffect } from "react";

type Panel = {
  setUnsaved: (unsaved: boolean) => void;
  /** Cierra el panel; si hay cambios sin guardar, pregunta antes. */
  requestClose: () => void;
};

export const PanelContext = createContext<Panel>({ setUnsaved: () => {}, requestClose: () => {} });

/** Avisa al panel si lo que se perdería al cerrar es algo que la persona escribió. */
export function useUnsavedChanges(unsaved: boolean) {
  const { setUnsaved } = useContext(PanelContext);
  useEffect(() => {
    setUnsaved(unsaved);
    return () => setUnsaved(false);
  }, [unsaved, setUnsaved]);
}
