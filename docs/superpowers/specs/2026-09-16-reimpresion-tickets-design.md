# Reimpresión de tickets con control de pesadas

**Estado:** diseño aprobado, sin implementar.
**Fecha:** 2026-09-16.

## Problema

Queda rastro de lo que se imprimió, pero **el código del ticket nunca llega al central**.

Verificado contra la base de producción de `lcc01` el 2026-09-16: en **730.479**
`operational_events` no hay una sola aparición de `print_id`, `ticket_no` ni
`print_job_id`.

Lo que sí hay, desde que arranca la tabla en junio de 2026, como `action.audit`:

| `action_type` | Filas | Contenido útil |
|---|---|---|
| `buffer.weights.accumulate` | 22.010 | cada pesada, con tag, valor y timestamp |
| `device.command` (print) | 6.593 | cada orden de impresión, con su `buffer_id` |
| `print.persist` | 3.810 | cada impresión efectiva, con su `buffer_id` |

El patrón es legible: para un `buffer_id` dado, secuencias de `accumulate` terminadas
por un `print.persist`. Cada ticket son las pesadas acumuladas entre dos impresiones
consecutivas de ese buffer — `clear_after_print: true` garantiza que no se solapen.

### El snapshot que nunca se emite

`PrintEscposFromBufferExecutor` (`crates/edge-agent/src/action_orchestrator.rs`) arma
tras cada impresión un `printed_snapshot` con exactamente lo que haría falta: `print_id`,
`ticket_no`, las `lines` renderizadas, `printed_at_utc`, lote, equipo, el resumen
estadístico y cada muestra con valor, unidad y timestamp. Y
`enrich_print_persist_payload_from_cache`
(`crates/edge-agent/src/mqtt_bridge/handlers/action.rs`) está escrita para adjuntarlo al
audit de `print.persist`.

**Ninguna de las dos se dispara.** El snapshot solo se guarda si hay un `print_job_id`,
y la enriquecedora solo lo busca si el payload trae uno: nada en el sistema lo setea. El
mecanismo está construido entero y sin conectar. Los 3.810 audits de `print.persist` de
`lcc01` viajan con `event`, `trigger`, `buffer_id` y `device_id`, y nada más.

### Los tres problemas

1. **No hay código de ticket en ninguna parte.** Es lo que rompe el pedido de fondo:
   sin él no se puede buscar por el número que el operario tiene en el papel.
2. **Aunque lo hubiera, sería inconsultable.** Vive dentro de un `payload_json` de una
   tabla de eventos genérica, sin índice por código y sin endpoint.
3. **Nada ata esas pesadas a la telemetría, ni impide reutilizarlas.** El botón
   *Imprimir seleccionados* del Histórico deja tildar cualquier fila y emitir tantos
   tickets como se quiera con las mismas pesadas. Una misma pesada puede hoy aparecer en
   cinco tickets distintos sin que nada lo impida ni lo registre. Para un registro de
   laboratorio eso es insostenible.

El correlativo lo asigna el edge en un SQLite local
(`crates/edge-agent/src/ticket_sequence.rs`, formato `LCC01-0000001`), y
`derive_print_id` acepta un `print_id` explícito en el payload — así que reimprimir con
el mismo código ya es posible a nivel protocolo.

## Objetivo

1. Que todo ticket impreso quede guardado como entidad consultable y permanente, con su
   fecha y hora de impresión.
2. Que se pueda buscar por código y reimprimir, con leyenda de reimpresión y la fecha
   en que se reimprimió.
3. Que **cada pesada pertenezca a un solo ticket vigente**, y que eso sea visible.
4. Que un ticket mal emitido se pueda anular liberando sus pesadas, sin borrar nada.
5. Que los tickets ya impresos se recuperen desde `operational_events` en contenido y
   fecha, para que el registro no arranque vacío — sabiendo que su código original es
   irrecuperable.

## No objetivos

- Mover el armado del ticket al central. El edge tiene que poder imprimir con el
  central caído, y eso lo rompería.
- Autenticación de quien reimprime o anula. Hoy la app no tiene usuarios; se registra
  cuándo y desde dónde, no quién.
- Tocar `web-ui` (la UI vieja de Next). **Todo el trabajo de interfaz va en
  `web-ui-v2`.** La pantalla nueva reutiliza el `DataTable` y la exportación a `.xlsx`
  que solo existen ahí.

## Decisiones tomadas

1. **La reimpresión es copia idéntica, marcada.** Se guardan las líneas ya renderizadas
   y se reemiten tal cual, anteponiendo la leyenda de reimpresión y la fecha. No se
   recalcula: si mañana cambia la plantilla o el cálculo, la reimpresión tiene que
   seguir coincidiendo con el papel original.
2. **Retención indefinida, en el central.** El ticket es registro de laboratorio y no se
   purga. Guardarlo en el edge queda descartado: los edges son bajo solicitud, no 24/7,
   y el listado tiene que poder consultarse con la balanza apagada — además de que una
   reinstalación se llevaría el registro.
3. **La unicidad de la pesada la impone la base, no la aplicación.** Un índice único
   parcial, no un chequeo en el código.
4. **En el camino manual el central reserva antes de imprimir.** Reservar después
   dejaría una ventana donde dos operarios emiten tickets con las mismas pesadas.
5. **Anular libera las pesadas.** El ticket anulado no se borra y sigue siendo
   consultable y reimprimible, con leyenda de anulado.

## Arquitectura

**No se inventa transporte: se conecta el que ya está construido.** El primer trabajo de
edge es hacer que el `printed_snapshot` efectivamente se emita — asignar un
`print_job_id` en el camino de impresión y propagarlo hasta el audit de `print.persist`.
Es un cambio chico contra código que ya existe, y a partir de ahí cada impresión viaja
al central con código, líneas y muestras. El outbox durable (`mqtt_outbox.db`) ya
garantiza que una impresión hecha con el central caído llegue al reconectar.

El central gana un handler que, al ingerir un `action.audit` de `print.persist` con
`printed_snapshot`, escribe una fila en `print_tickets` en vez de dejarlo sepultado en un
`payload_json`. Un tópico dedicado (`print/ticket`) se evaluó y se descartó: sería un
segundo camino para el mismo dato.

### Backfill: contenido sí, código no

Los tickets ya impresos **se pueden reconstruir en contenido pero no en código**, porque
el código nunca llegó al central. Para cada `buffer_id`, las pesadas acumuladas entre dos
`print.persist` consecutivos son exactamente las de un ticket, y el `ts` del
`print.persist` es su hora de impresión.

Lo que no se puede es decir a qué número corresponde cada uno. El backfill, entonces,
crea `print_tickets` con `origin = 'automation'`, `status = 'printed'`, sus pesadas y su
hora, y un `ticket_code` marcado explícitamente como reconstruido — nunca uno inventado
que pueda confundirse con el del papel. La búsqueda por código no los alcanza; la
búsqueda por balanza y fecha sí.

Es idempotente por `UNIQUE (edge_id, ticket_code)` y no reserva pesadas en
`ticket_samples`: las muestras del audit están identificadas por valor y timestamp, y
atarlas a `telemetry_ingest_events` a posteriori tiene la misma ambigüedad que el camino
automático. La reserva rige de la implementación en adelante.

### Migración `0023_print_tickets.sql`

```sql
CREATE TABLE print_tickets (
    id              BIGSERIAL PRIMARY KEY,
    ticket_code     TEXT NOT NULL,
    edge_id         BIGINT NOT NULL REFERENCES edges(id),
    device_id       BIGINT REFERENCES devices(id),
    origin          TEXT NOT NULL CHECK (origin IN ('manual', 'automation')),
    status          TEXT NOT NULL CHECK (status IN ('pending', 'printed', 'voided')),
    printed_at      TIMESTAMPTZ,
    registered_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lines_json      JSONB,
    summary_json    JSONB NOT NULL,
    voided_at       TIMESTAMPTZ,
    void_reason     TEXT,
    UNIQUE (edge_id, ticket_code)
);

CREATE TABLE ticket_samples (
    ticket_id   BIGINT NOT NULL REFERENCES print_tickets(id),
    sample_id   BIGINT NOT NULL REFERENCES telemetry_ingest_events(id),
    released_at TIMESTAMPTZ,
    PRIMARY KEY (ticket_id, sample_id)
);

-- La garantia del objetivo 3: una pesada pertenece a un solo ticket VIGENTE.
CREATE UNIQUE INDEX uq_ticket_samples_activo
    ON ticket_samples(sample_id) WHERE released_at IS NULL;

CREATE TABLE ticket_reprints (
    id           BIGSERIAL PRIMARY KEY,
    ticket_id    BIGINT NOT NULL REFERENCES print_tickets(id),
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    printed_at   TIMESTAMPTZ,
    source       TEXT NOT NULL
);

CREATE TABLE ticket_counters (
    edge_id       BIGINT PRIMARY KEY REFERENCES edges(id),
    next_sequence BIGINT NOT NULL CHECK (next_sequence >= 1)
);
```

Ninguna FK lleva `ON DELETE CASCADE`, igual que el resto del esquema: un borrado con
dependencias tiene que fallar, no destruir historial en silencio.

`status` distingue el ticket reservado del efectivamente impreso. `lines_json` es nulo
hasta que el edge reporta lo que salió por la impresora.

### Numeración: dos asignadores que no pueden chocar

Los dos caminos emiten a la vez, así que no pueden compartir contador.

- **Automático:** sigue el correlativo local del edge, formato intacto
  (`LCC01-0000001`). No se toca, para no volver ambiguo el papel ya impreso en `lcc01`.
- **Manual:** lo numera el central desde `ticket_counters`, formato `LCC01-M0000001`.

Imposible que colisionen, y de un vistazo se sabe de dónde salió cada ticket. Esto
además saca a los tickets manuales de la dependencia del SQLite del edge, que es
frágil: `uninstall-edge.ps1 -RemoveData` lo borra y la numeración vuelve a `0000001`.

Para el camino automático ese riesgo persiste, así que `UNIQUE (edge_id, ticket_code)`
hace que un código repetido sea rechazado en vez de pisar el ticket viejo, y el rechazo
se registra como evento operativo. Aparte, `uninstall-edge.ps1` debe dejar de borrar
`ticket_sequence.db` con `-RemoveData`.

## Camino manual: reservar, imprimir, completar

### `POST /api/tickets`

Cuerpo: `edge_code`, `device_code`, `sample_ids[]`, `batch`, `description`.

En una sola transacción:

1. `UPDATE ticket_counters ... RETURNING` para asignar el correlativo.
2. `INSERT INTO print_tickets` con `status = 'pending'` y `summary_json` calculado.
3. `INSERT INTO ticket_samples` con las muestras.

Si alguna pesada ya pertenece a un ticket vigente, el índice parcial hace fallar la
transacción. **No se imprimió nada.**

El índice solo dice que hubo conflicto, no cuál, así que el endpoint consulta las
pesadas pedidas contra `ticket_samples` vigentes y responde **409** con cada
`sample_id` en conflicto y el `ticket_code` que lo tiene. Esa consulta es para el
mensaje de error, no para decidir: quien decide es la restricción, porque una
verificación previa seguida de un insert tiene carrera entre ambos pasos.

Con la reserva hecha, el central emite `device.command print` contra el edge, pasando el
`print_id` ya asignado para que `derive_print_id` lo respete en vez de consumir el
correlativo local.

### Completar o soltar

El edge imprime, renderiza y reporta. El ticket pasa a `printed` con sus `lines_json` y
el `printed_at` real.

Si el print falla, llega por `cmd/action/result` — el mismo camino que alimenta el aviso
de acción fallida ya existente — y el central anula el ticket pendiente y libera sus
muestras. Sin esto, una impresora sin papel dejaría pesadas trabadas para siempre.

Un ticket que queda `pending` más de un umbral razonable (arranque: 15 minutos) se
libera por barrido, para cubrir el caso de que ni el resultado ni el ticket lleguen
nunca.

## Camino automático: imprimir, reportar, reconciliar

La automatización dispara en el edge y tiene que funcionar con el central caído, así que
no se puede reservar antes.

Una vez conectado el `print_job_id`, el audit de `print.persist` viaja con el
`printed_snapshot` completo: código, líneas renderizadas, `printed_at_utc`, equipo, lote
y las muestras consumidas con valor, unidad y timestamp. El edge no conoce el `id` de
`telemetry_ingest_events`, así que la correspondencia es por `(tag_code, ts, valor)`.

El central, al ingerir ese audit:

1. Inserta el ticket ya en `printed`.
2. Resuelve cada muestra contra `telemetry_ingest_events` por `(tag_code, ts, valor)`.
3. Intenta reservarlas. Las que ya pertenecen a otro ticket vigente **no** se reservan y
   quedan asentadas como evento operativo con ambos códigos de ticket.

El ticket se guarda igual: el papel ya salió, negarse a registrarlo sería peor. El
conflicto se reporta, no se esconde.

## Reimpresión

`POST /api/tickets/{code}/reprint`. Toma las `lines_json` guardadas, las manda al edge
con una marca que antepone la leyenda de reimpresión y la fecha del pedido, y asienta la
fila en `ticket_reprints`. No toca `ticket_samples`: una reimpresión no consume nada y
se pueden hacer todas las necesarias.

El edge necesita un cambio acotado en `action_orchestrator`: un modo que imprima líneas
literales con el encabezado de reimpresión, en vez de renderizar desde el buffer.

## Anulación

`POST /api/tickets/{code}/void`, con motivo obligatorio. Marca `voided_at` y
`void_reason`, y pone `released_at` en sus `ticket_samples`. Las pesadas vuelven a estar
disponibles; el ticket sigue consultable y reimprimible, con leyenda de anulado.

## UI (`web-ui-v2` únicamente)

### Pantalla nueva `/tickets`

Listado sobre el `DataTable` existente: código, balanza, fecha y hora de impresión,
lote, cantidad de muestras, estado. Búsqueda por código y filtro por rango de fechas.
Por fila: ver el detalle (las líneas tal cual se imprimieron), reimprimir, anular.
Hereda la exportación a `.xlsx` ya implementada.

### Histórico

`get_tag_history` pasa a devolver el `id` de la muestra y el `ticket_code` que la tiene,
si hay alguno. Con eso:

- Las filas ya usadas se muestran con su código de ticket y no se dejan tildar.
- `history-columns.tsx` puede abandonar el `rowKey` derivado de
  `tag + ts + ordinal entre las que comparten ese ts`, un esquema que su propio
  comentario explica que se inventó por no tener un identificador real.

`print-selected-button.tsx` se reescribe: hoy manda N acciones
`buffer.weights.accumulate` seguidas de un `device.command`; pasa a ser una sola llamada
a `POST /api/tickets`. Queda bastante más simple, pero es reescritura, no ajuste.

## Modos de fallo

| Situación | Comportamiento |
|---|---|
| Pesada ya usada, camino manual | 409 antes de imprimir, con el ticket que la tiene. No se imprime nada. |
| Pesada ya usada, camino automático | El ticket se guarda; el conflicto queda como evento operativo. |
| Impresora falla en el camino manual | `cmd/action/result` anula el ticket pendiente y libera las pesadas. |
| El edge nunca reporta | Barrido libera los `pending` de más de 15 minutos. |
| Edge sin conexión al imprimir | El outbox entrega el ticket al reconectar. |
| Código de ticket repetido | `UNIQUE (edge_id, ticket_code)` lo rechaza; queda como evento operativo. |
| Reinstalación del edge | `uninstall-edge.ps1` deja de borrar `ticket_sequence.db`. |

## Pruebas

**Base:** que el índice parcial rechace una segunda reserva de la misma pesada, y que la
acepte después de anular el primer ticket. Es la prueba central del objetivo 3.

**Central:** reserva exitosa; 409 con el detalle del conflicto; liberación ante print
fallido; barrido de pendientes; reconciliación del camino automático con y sin
conflicto; rechazo de código repetido; materialización de un `action.audit` de
`print.persist` en un `print_tickets`, y que un audit sin `printed_snapshot` se ignore
sin romper la ingestión.

**Backfill:** que agrupe correctamente las pesadas entre dos `print.persist` consecutivos
del mismo `buffer_id`; que corra dos veces sobre el mismo `operational_events` y deje el
mismo resultado; que una secuencia incompleta (pesadas sin impresión que las cierre, o
una impresión sin pesadas previas) se saltee dejando constancia, en vez de abortar la
corrida entera.

**Edge:** que una impresión exitosa genere el `printed_snapshot` y que el audit de
`print.persist` lo lleve adjunto — la prueba que faltaba y que habría evitado que el
mecanismo viviera meses desconectado; impresión de líneas literales con encabezado de
reimpresión; que el `print_id` recibido no consuma el correlativo local.

**UI:** filas ya usadas no seleccionables; el 409 se muestra con los códigos en
conflicto; listado, búsqueda por código, reimpresión y anulación.

Todo por TDD, como el resto del trabajo reciente en `web-ui-v2`.

## Rollout

1. **Conectar el `print_job_id` en el edge**, para que el `printed_snapshot` empiece a
   emitirse. Es el cambio más chico de todos y el que más urge: cada día que pasa sin él
   es un día de tickets impresos cuyo código se pierde para siempre. Se despliega con
   `update-edge.ps1` y no cambia nada visible.
2. Migración, handler del audit de `print.persist` y backfill en el central. Sin UI.
   Desde acá el registro existe, poblado hacia atrás en contenido y hacia adelante
   completo, consultable por SQL aunque todavía no haya pantalla.
3. Endpoints de consulta, reimpresión y anulación, más el modo de líneas literales en el
   edge.
4. Pantalla de tickets y cambios del Histórico, que es cuando aparecen la reserva de
   pesadas y el bloqueo de las ya usadas.

El orden importa: el paso 1 antes que el 2 porque detiene la pérdida, y el 2 antes que
el 3 porque no tiene sentido construir búsqueda sobre una tabla vacía.

## Riesgos abiertos

- **`prd01` no imprime.** Esta mejora no aplica a la instalación nueva; es para
  despliegues tipo `lcc01`. Si mañana `prd01` suma impresora, funciona sin cambios.
- **Identificación de muestras en el camino automático.** Resolver por
  `(tag_code, ts, valor)` puede ser ambiguo si dos muestras del mismo tag comparten
  `ts` exacto, que es justamente lo que ocurre en el Histórico. La reconciliación debe
  resolver por orden de llegada y dejar constancia cuando la correspondencia sea dudosa,
  en vez de elegir en silencio.
- **El registro depende de una automatización configurada a mano.** El audit de
  `print.persist` solo existe si el tag tiene esa acción en su `metadata_json`. Un tag de
  balanza con impresión pero sin ella imprime sin dejar rastro, y nada lo advierte. Antes
  del backfill hay que auditar qué tags con impresión la tienen; a futuro, que el central
  registre un evento operativo cuando vea un `device.command print` sin su
  `print.persist` correspondiente.
- **Los tickets recuperados no tienen código ni reservan pesadas.** Son consultables por
  balanza y fecha, no por número, y sus muestras no quedan marcadas como usadas, así que
  podrían volver a entrar en un ticket nuevo. Las dos cosas son deliberadas: inventar un
  código que se confunda con el del papel, o atar muestras a posteriori por valor y
  timestamp, sería adivinar. Pero conviene saberlo.
- **El alcance del backfill es `lcc01` y arranca en junio de 2026**, que es donde empieza
  `operational_events`. Lo anterior no existe.
