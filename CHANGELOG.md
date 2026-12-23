# Changelog

All notable changes to this project will be documented in this file.

## [Sin publicar]

### Agregado
- Configuración de edges, conexiones, equipos y tags desde la web, con borrador, revisión antes de aplicar, historial de versiones con sus cambios y vuelta atrás, que también restaura el borrador.
- `CENTRAL_CONFIG_EDIT_KEY`: clave para editar desde el panel. Vacía, el panel es de solo lectura.
- El agente informa su versión y los drivers que tiene.

### Cambiado
- Un edge configurado desde el panel recibe su última versión publicada, no el catálogo en vivo. Los cambios por SQL en esos edges quedan pendientes hasta publicarlos.
- `docker/db-seed.sh` no pisa los edges configurados desde el panel, salvo con `SEED_OVERWRITE_MANAGED=1`.

### Despliegue
- Orden: migración `0024`, central, web, agentes. Antes de volver a un central anterior, ver `docs/runbook-core-operations.md`, sección 7.2.

## [1.0.0] - 2026-02-26

### Added
- Initial stable release baseline (`v1.0.0`) for central and edge deployment flows.
- Central deployment using Docker Compose with separated profiles:
  - infrastructure services
  - database seed job
  - central-server runtime
- Reproducible DB seed flow with profiles (`minimal`, `sim20`, `full`).
- Operational deployment documentation for central compose flow.

### Notes
- This is the first formal release entry.
- Future releases should be appended as new sections above this version.
