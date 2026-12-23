import { createFileRoute } from "@tanstack/react-router";
import { DiagramPage } from "@/components/diagrams/diagram-page";

export const Route = createFileRoute("/diagrams/$diagramId")({
  component: DiagramRoute,
  staticData: { breadcrumb: "Plano" },
});

function DiagramRoute() {
  const { diagramId } = Route.useParams();
  // `key`: cambiar de plano descarta la seleccion y el panel abierto del anterior.
  return <DiagramPage key={diagramId} id={Number(diagramId)} />;
}
