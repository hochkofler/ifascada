import { createFileRoute } from "@tanstack/react-router";
import { ConfigRoutePage } from "@/components/config/config-page";

export const Route = createFileRoute("/config")({
  component: ConfigRoutePage,
  staticData: { breadcrumb: "Equipos" },
});
