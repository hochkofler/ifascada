import { useEffect } from "react";
import { useFormContext } from "react-hook-form";
import type { FormValues } from "./form-rules";

/** Completa un campo con una propuesta hasta que la persona lo escribe. `null`: sin propuesta. */
export function useProposal(name: string, proposal: string | null) {
  const { setValue, formState } = useFormContext<FormValues>();
  const touched = Boolean(formState.dirtyFields[name]);
  useEffect(() => {
    if (proposal !== null && !touched) setValue(name, proposal);
  }, [name, proposal, touched, setValue]);
}
