# Planos interactivos

Pantalla **Operación → Planos** de `web-ui-v2`: una imagen de la planta con los sensores encima,
su valor en vivo (sondeo de 2,5 s) y su estado según límites.

## Qué significa cada estado

| Estado | Cuándo | Cómo se ve |
|---|---|---|
| Alarma | El valor alcanza o supera la alarma alta/baja | Rojo, con borde que late |
| Aviso | Alcanza o supera el aviso alto/bajo | Naranja |
| Normal | Tiene límites y está dentro | Gris, con ✓ |
| Sin límites | El sensor no tiene límites cargados | Gris, sin marca |
| Sin dato reciente | El edge, la conexión o la muestra no están vigentes | Punteado, con la edad del dato |
| Lectura inválida | Calidad `Bad` o `Error` | Punteado, `—` en vez del número |

Un sensor callado **nunca** es alarma: los edges corren bajo solicitud. Los límites solo cambian lo
que se ve; no generan eventos, no notifican y no accionan nada en el edge.

## Dónde vive cada cosa

- `diagrams`: un documento JSON por plano (`definition_json`) y su imagen. `version` evita que dos
  ediciones simultáneas se pisen (la segunda recibe 409).
- `tag_limits`: límites por sensor, compartidos por todos los planos. No están en
  `tags.metadata_json` porque esa columna viaja en la configuración firmada del edge.
- Migración: `0023_diagrams_and_tag_limits.sql`. En una base existente hay que aplicarla antes de
  actualizar el central.

## Agregar un tipo de elemento

1. Un componente en `web-ui-v2/src/components/diagrams/elements/` que reciba `ElementProps` y
   dibuje SVG entre (0,0) y (w,h).
2. Una entrada en `ELEMENT_KINDS` (`element-registry.ts`).
3. Su nombre en `diagrams.kinds` de `locales/es.ts` y `locales/en.ts`.

El central y la base no cambian: guardan el elemento sin interpretarlo. Una web anterior muestra un
tipo que no conoce como «no compatible» y lo conserva al guardar.
