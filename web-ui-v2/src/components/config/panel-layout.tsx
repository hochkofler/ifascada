import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

/** Panel lateral. Un clic afuera no lo cierra: se perdería lo escrito. */
export function ConfigSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="w-full gap-0 sm:max-w-xl"
        onInteractOutside={(event) => event.preventDefault()}
      >
        {children}
      </SheetContent>
    </Sheet>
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
  busy,
  submitLabel,
  closeLabel,
  onClose,
  children,
}: {
  busy: boolean;
  submitLabel?: string;
  closeLabel?: string;
  onClose: () => void;
  /** Avisos, siempre a la vista junto a los botones. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <SheetFooter className="border-t">
      {children}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {closeLabel ?? t("config.unlock.cancel")}
        </Button>
        <Button type="submit" disabled={busy}>
          {submitLabel ?? t("config.form.save")}
        </Button>
      </div>
    </SheetFooter>
  );
}
