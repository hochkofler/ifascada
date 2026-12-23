import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { notify } from "@/components/notifications";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { deleteDiagram, type Diagram } from "@/lib/diagrams-api";

export function DeleteDiagramButton({ diagram }: { diagram: Diagram }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationKey: ["delete-diagram"],
    mutationFn: () => deleteDiagram(diagram.id),
    onSuccess: async () => {
      notify.success("diagrams.deleted");
      await navigate({ to: "/diagrams" });
      queryClient.removeQueries({ queryKey: ["diagram", diagram.id] });
      await queryClient.invalidateQueries({ queryKey: ["diagrams"] });
    },
    onError: (e) => {
      notify.apiError(e, "diagrams.deleteFailed");
    },
  });
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("diagrams.delete")}
          title={t("diagrams.delete")}
          disabled={remove.isPending}
        >
          <Trash2 />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("diagrams.deleteTitle", { name: diagram.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("diagrams.deleteBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("diagrams.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              remove.mutate();
            }}
          >
            {t("diagrams.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
