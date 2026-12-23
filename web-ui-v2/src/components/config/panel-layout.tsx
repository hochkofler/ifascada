import { useContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { PanelContext } from "./panel-context";

/** Panel lateral. Un clic afuera no lo cierra, y con cambios sin guardar pregunta antes. */
export function ConfigSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const requestClose = () => (unsaved ? setAsking(true) : onClose());

  return (
    <PanelContext value={{ setUnsaved, requestClose }}>
      <Sheet open onOpenChange={(open) => !open && requestClose()}>
        <SheetContent
          className="w-full gap-0 sm:max-w-xl"
          onInteractOutside={(event) => event.preventDefault()}
        >
          {children}
        </SheetContent>
      </Sheet>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("config.form.unsaved.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("config.form.unsaved.help")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("config.form.unsaved.stay")}</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>
              {t("config.form.unsaved.leave")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PanelContext>
  );
}

export function PanelHeader({ title, description }: { title: string; description?: string }) {
  const { t } = useTranslation();
  return (
    <SheetHeader className="border-b pr-10">
      <SheetTitle>{title}</SheetTitle>
      <SheetDescription>{description ?? t("config.form.draftNote")}</SheetDescription>
    </SheetHeader>
  );
}

export function PanelBody({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto p-4">{children}</div>
  );
}

export function PanelFooter({
  blocked,
  submitLabel,
  closeLabel,
  children,
}: {
  /** Guardando, o falta elegir en un conflicto. */
  blocked: boolean;
  submitLabel?: string;
  closeLabel?: string;
  /** Avisos, siempre a la vista junto a los botones. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { requestClose } = useContext(PanelContext);
  return (
    <SheetFooter className="border-t">
      {children}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={requestClose}>
          {closeLabel ?? t("config.unlock.cancel")}
        </Button>
        <Button type="submit" disabled={blocked}>
          {submitLabel ?? t("config.form.save")}
        </Button>
      </div>
    </SheetFooter>
  );
}
