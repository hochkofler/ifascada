import { createFileRoute } from "@tanstack/react-router";
import { DiagramListPage } from "@/components/diagrams/diagram-list-page";

export const Route = createFileRoute("/diagrams/")({
  component: DiagramListPage,
  staticData: { breadcrumb: "Planos" },
});
