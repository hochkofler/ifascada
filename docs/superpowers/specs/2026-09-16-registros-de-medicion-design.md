# Registros de medición y sus salidas

**Estado:** diseño aprobado, sin implementar.
**Fecha:** 2026-09-16, reencuadrado 2026-09-17.
**Reemplaza a:** `2026-09-16-reimpresion-tickets-design.md`, que modelaba esto como
"tickets" y clavaba el acoplamiento a la impresión en el esquema de la base.

## Problema

El pedido que originó este diseño fue "poder reimprimir un ticket según su código". Al
buscar dónde vivían esos tickets apareció algo más de fondo: **la entidad no existe**, y
el sistema la sustituye por código de impresión repartido entre el edge y una tabla de
eventos.

### Lo que hay, verificado contra producción

En la base de `lcc01` el 2026-09-16, sobre **730.479** `operational_events`: cero
apariciones de `print_id`, `ticket_no` o `print_job_id`. El número que el operario tiene
en el papel **nunca llega al central**.

Lo que sí llega, desde que arranca la tabla en junio de 2026, como `action.audit`:

| `action_type` | Filas | Contenido útil |
|---|---|---|
| `buffer.weights.accumulate` | 22.010 | cada pesada, con tag, valor y timestamp |
| `device.command` (print) | 6.593 | cada orden de impresión, con su `buffer_id` |
| `print.persist` | 3.810 | cada impresión efectiva, con su `buffer_id` |

El patrón es legible: para un `buffer_id` dado, secuencias de `accumulate` terminadas por
un `print.persist`. Las pesadas entre dos impresiones consecutivas de ese buffer son
exactamente las de una medición — `clear_after_print: true` garantiza que no se solapen.

### El mecanismo construido y nunca conectado

`PrintEscposFromBufferExecutor` arma tras cada impresión un `printed_snapshot` con todo
lo necesario: identificador, líneas renderizadas, `printed_at_utc`, lote, equipo, el
resumen estadístico y cada muestra con valor, unidad y timestamp. Y
`enrich_print_persist_payload_from_cache`
(`crates/edge-agent/src/mqtt_bridge/handlers/action.rs`) está escrita para adjuntarlo al
audit de `print.persist`.

**Ninguna de las dos se dispara.** El snapshot solo se guarda si hay un `print_job_id`, y
la enriquecedora solo lo busca si el payload trae uno: nada en el sistema lo setea. El
mecanismo está completo y sin conectar, y ninguna prueba lo cubre. Cada impresión que
ocurre mientras tanto pierde su identificador para siempre.

### El problema de modelo

Un SCADA adquiere, almacena, presenta y controla. La impresión de un comprobante es una
*salida*, no un concepto del dominio. Hoy está al revés, y se nota en el código:

- 4 de los 6 ejecutores de `action_orchestrator.rs` son impresión.
- `PrintEscposFromBufferExecutor::execute` ocupa 264 líneas armando un comprobante de
  laboratorio: columnas con `pad_left`/`pad_right`, encabezado de estadísticas, lote,
  equipo.
- Hay un `std_dev_sample` y un coeficiente de variación dentro del agente que lee el
  puerto serie.
- `ticket_sequence.rs` es un correlativo de papel viviendo en un agente SCADA.

El concepto que falta es el **registro de medición**: un conjunto de muestras, un resumen
calculado y un contexto (lote, equipo, descripción). Imprimir es una salida de ese
registro; exportar a Excel es otra. El código identifica al registro, no al papel, y
"reimprimir" es reemitir un registro existente hacia una salida.

### Cómo lo resuelve la industria

Esto no es una opinión de diseño: tiene nombre, estándar y precedente.

**ISA-95** ubica al SCADA en el nivel 2 (control y adquisición en tiempo real) y pone en
el nivel 3, el MES, la responsabilidad de recolectar datos, hacer cumplir la calidad y
seguir cada lote — el registro electrónico de lote vive ahí. El pesaje y dispensado son
funciones de nivel 3. Lo que hay hoy es código de nivel 3 ejecutándose dentro de un
agente de nivel 2.

**Los SCADA comerciales separan explícitamente las dos cosas.** Ignition tiene una página
de documentación titulada literalmente *Tag History vs. Transaction Groups*: el historial
de tags guarda la serie temporal cruda, y los *transaction groups* capturan, ante un
disparador, el estado de varios tags bajo una marca de tiempo compartida y escriben **una
fila** en una tabla SQL propia. Es exactamente la separación entre
`telemetry_ingest_events` y `measurement_records` que propone este diseño. Y cuando hace
falta un registro de lote de verdad sobre Ignition, se agrega un módulo MES aparte: ni
siquiera el fabricante del SCADA mete el batch record adentro del SCADA.

**En industrias reguladas el sistema de registro es una base relacional común**, no el
historian, precisamente para satisfacer 21 CFR Part 11 y el Anexo 11 europeo; el
historian queda para analítica. Acá eso ya se cumple: Postgres/TimescaleDB está.

### Y la consecuencia que hace esto urgente

Nada ata las muestras a un registro, así que nada impide reutilizarlas. El botón
*Imprimir seleccionados* del Histórico deja tildar cualquier fila y emitir tantos
comprobantes como se quiera con las mismas pesadas. Una misma pesada puede hoy aparecer
en cinco comprobantes sin que nada lo impida ni lo registre.

### El planteo está invertido

El principio ALCOA+ que aplica a cualquier sistema informatizado en entorno GxP es que
**el registro original es el electrónico, con sus metadatos; lo impreso es secundario**.
Un informe en papel no es el registro: es una vista de él.

Hoy en `lcc01` pasa lo contrario. El único lugar donde existe el identificador de una
pesada emitida es el papel que tiene el operario. No hay registro electrónico del que el
papel sea una copia — el papel *es* el registro, y es irrecuperable si se pierde.

Eso reencuadra el pedido original. "Poder reimprimir un ticket" suena a comodidad; lo que
en realidad falta es el registro electrónico, y la reimpresión es apenas una de las cosas
que se vuelven posibles cuando existe. Si estas pesadas alimentan registros de lote, la
ausencia de ese registro es un problema de integridad de datos antes que una
funcionalidad faltante.

**Esto último hay que confirmarlo, no asumirlo:** si estas cabinas de pesada están dentro
del alcance GxP de la planta, aplican 21 CFR Part 11 y el Anexo 11, con lo que eso
implica en audit trail y atribución. Si son una ayuda interna sin valor regulatorio, no.
La respuesta cambia cuánto rigor corresponde, y no es una decisión de ingeniería.

## Objetivo

1. Que exista el **registro de medición** como entidad consultable y permanente, con sus
   muestras, su resumen, su contexto y su momento.
2. Que **cada muestra pertenezca a un solo registro vigente**, y que eso sea visible.
   Es integridad de datos del SCADA, no una regla de impresión.
3. Que un registro se pueda buscar por código y **reemitir** hacia una salida, con
   constancia de cada emisión: la original, las reimpresiones, las exportaciones.
4. Que un registro mal emitido se pueda anular liberando sus muestras, sin borrar nada.
5. Que los registros ya impresos se recuperen desde `operational_events` en contenido y
   fecha, sabiendo que su código original es irrecuperable.

## No objetivos

- **Sacar la impresión del edge.** El 2026-09-12 el central estuvo 36 horas caído tras un
  apagón y el edge siguió imprimiendo. Con el render en el central, esas 36 horas habrían
  sido producción parada. La autonomía del edge es un requisito, no un accidente.
- **Generalizar el render del edge en esta entrega.** Es la solución de fondo y está
  descrita en *Deuda asumida*, pero es un programa aparte.
- Autenticación de quien reemite o anula. Hoy la app no tiene usuarios: se registra
  cuándo, por qué y desde dónde, pero no quién. **Es una limitación con consecuencia, no
  una simplificación inocente**: la *A* de ALCOA es *atribuible*, y un audit trail sin
  identidad de usuario no satisface Part 11. Ver *Riesgos abiertos*.
- Tocar `web-ui` (la UI vieja de Next). **Todo el trabajo de interfaz va en
  `web-ui-v2`.** La pantalla nueva reutiliza el `DataTable` y la exportación a `.xlsx`
  que solo existen ahí.

## Decisiones tomadas

1. **El registro es la entidad; la impresión es una salida.** Ninguna tabla se llama
   "ticket". La impresión aparece recién en `record_emissions.output_type`, al lado de la
   exportación.
2. **La reemisión es copia idéntica, marcada.** Se guardan las líneas ya renderizadas y
   se reemiten tal cual, anteponiendo la leyenda de reimpresión y la fecha. No se
   recalcula: si mañana cambia la plantilla, la reimpresión tiene que seguir coincidiendo
   con el papel original.
3. **Retención indefinida, en el central.** Es registro de laboratorio y no se purga.
   Guardarlo en el edge queda descartado: los edges son bajo solicitud, no 24/7, y el
   listado tiene que poder consultarse con la balanza apagada.
4. **La unicidad de la muestra la impone la base, no la aplicación.** Un índice único
   parcial, no un chequeo en el código.
5. **En el camino manual el central reserva antes de emitir.** Reservar después dejaría
   una ventana donde dos operarios emiten registros con las mismas muestras.
6. **Anular libera las muestras.** El registro anulado no se borra y sigue siendo
   consultable y reemitible, con leyenda de anulado.

## Modelo

### Migración `0023_measurement_records.sql`

```sql
CREATE TABLE measurement_records (
    id             BIGSERIAL PRIMARY KEY,
    record_code    TEXT NOT NULL,
    edge_id        BIGINT NOT NULL REFERENCES edges(id),
    device_id      BIGINT REFERENCES devices(id),
    origin         TEXT NOT NULL CHECK (origin IN ('manual', 'automation', 'backfill')),
    status         TEXT NOT NULL CHECK (status IN ('pending', 'recorded', 'voided')),
    measured_at    TIMESTAMPTZ,
    registered_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    context_json   JSONB NOT NULL DEFAULT '{}'::jsonb,  -- lote, equipo, descripcion
    summary_json   JSONB NOT NULL,                      -- n, suma, promedio, min, max, std, cv
    rendered_json  JSONB,                               -- las lineas tal cual se emitieron
    voided_at      TIMESTAMPTZ,
    void_reason    TEXT,
    UNIQUE (edge_id, record_code)
);

CREATE TABLE record_samples (
    record_id   BIGINT NOT NULL REFERENCES measurement_records(id),
    sample_id   BIGINT NOT NULL REFERENCES telemetry_ingest_events(id),
    released_at TIMESTAMPTZ,
    PRIMARY KEY (record_id, sample_id)
);

-- La garantia del objetivo 2: una muestra pertenece a un solo registro VIGENTE.
CREATE UNIQUE INDEX uq_record_samples_activo
    ON record_samples(sample_id) WHERE released_at IS NULL;

CREATE TABLE record_emissions (
    id            BIGSERIAL PRIMARY KEY,
    record_id     BIGINT NOT NULL REFERENCES measurement_records(id),
    emission_no   INT NOT NULL,    -- 1 = original, 2..n = copias. Se imprime en el papel.
    output_type   TEXT NOT NULL,   -- 'escpos_print', 'xlsx_export', ...
    kind          TEXT NOT NULL CHECK (kind IN ('original', 'reissue')),
    reason        TEXT,            -- obligatorio cuando kind = 'reissue'
    requested_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at  TIMESTAMPTZ,
    source        TEXT NOT NULL,
    detail_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
    UNIQUE (record_id, emission_no),
    CHECK (kind = 'original' OR reason IS NOT NULL)
);

CREATE TABLE record_counters (
    edge_id       BIGINT PRIMARY KEY REFERENCES edges(id),
    next_sequence BIGINT NOT NULL CHECK (next_sequence >= 1)
);
```

Ninguna FK lleva `ON DELETE CASCADE`, igual que el resto del esquema: un borrado con
dependencias tiene que fallar, no destruir historial en silencio.

`record_emissions` unifica la impresión original, cada reimpresión y cada exportación en
una sola bitácora. La emisión original es una fila con `kind = 'original'`, no un campo
aparte del registro.

### Identidad de la muestra

`telemetry_ingest_events.id BIGSERIAL PRIMARY KEY` ya existe; lo que falta es que
`get_tag_history` lo devuelva. Hoy no lo hace, y por eso `history-columns.tsx` tiene que
derivar un `rowKey` a partir de `tag + ts + ordinal entre las que comparten ese ts` —
esquema que su propio comentario explica como un apaño por no tener identificador real.

Exponer el `id` resuelve las dos cosas: da la identidad que necesita `record_samples` y
permite tirar ese apaño.

### Numeración

Los dos caminos emiten a la vez, así que no pueden compartir contador.

- **Automático:** sigue el correlativo local del edge, formato intacto
  (`LCC01-0000001`). No se toca, para no volver ambiguo el papel ya impreso.
- **Manual:** lo numera el central desde `record_counters`, formato `LCC01-M0000001`.
- **Recuperado:** el backfill usa un prefijo propio que nunca pueda confundirse con
  ninguno de los dos.

`UNIQUE (edge_id, record_code)` hace que un código repetido sea rechazado en vez de pisar
un registro viejo, y el rechazo queda como evento operativo. Esto importa porque
`uninstall-edge.ps1 -RemoveData` borra `ticket_sequence.db` y reinicia la numeración del
edge: además de la restricción, el instalador debe dejar de borrar ese archivo.

## Camino manual: reservar, emitir, completar

### `POST /api/records`

Cuerpo: `edge_code`, `device_code`, `sample_ids[]`, `batch`, `description`.

En una sola transacción:

1. `UPDATE record_counters ... RETURNING` para asignar el correlativo.
2. `INSERT INTO measurement_records` con `status = 'pending'` y `summary_json` calculado.
3. `INSERT INTO record_samples` con las muestras.

Si alguna muestra ya pertenece a un registro vigente, el índice parcial hace fallar la
transacción. **No se emitió nada.**

El índice solo dice que hubo conflicto, no cuál, así que el endpoint consulta las
muestras pedidas contra `record_samples` vigentes y responde **409** con cada `sample_id`
en conflicto y el `record_code` que lo tiene. Esa consulta es para el mensaje de error,
no para decidir: quien decide es la restricción, porque verificar y después insertar
tiene carrera entre los dos pasos.

Con la reserva hecha, el central registra la emisión (`kind = 'original'`, `output_type =
'escpos_print'`) y manda `device.command print` al edge, pasando el código ya asignado
para que `derive_print_id` lo respete en vez de consumir el correlativo local.

### Completar o soltar

El edge imprime, renderiza y reporta. El registro pasa a `recorded` con su
`rendered_json` y su `measured_at` real, y la emisión a `completed_at`.

Si la impresión falla, llega por `cmd/action/result` — el mismo camino que alimenta el
aviso de acción fallida ya existente — y el central anula el registro pendiente y libera
sus muestras. Sin esto, una impresora sin papel dejaría muestras trabadas para siempre.

Un registro que queda `pending` más de un umbral (arranque: 15 minutos) se libera por
barrido, para cubrir el caso de que ni el resultado ni el reporte lleguen nunca.

## Camino automático: emitir, reportar, reconciliar

La automatización dispara en el edge y tiene que funcionar con el central caído, así que
no se puede reservar antes.

El primer trabajo de edge es **conectar el `print_job_id`** para que el
`printed_snapshot` efectivamente se emita. Es un cambio chico contra código que ya
existe. A partir de ahí, el audit de `print.persist` viaja con el snapshot completo, y el
outbox durable (`mqtt_outbox.db`) garantiza que una impresión hecha sin central llegue al
reconectar.

El central, al ingerir ese audit:

1. Inserta el registro ya en `recorded`, con su emisión original.
2. Resuelve cada muestra contra `telemetry_ingest_events` por `(tag_code, ts, valor)` —
   el edge no conoce el `id`.
3. Intenta reservarlas. Las que ya pertenecen a otro registro vigente **no** se reservan
   y quedan asentadas como evento operativo con ambos códigos.

El registro se guarda igual: el papel ya salió, negarse a registrarlo sería peor. El
conflicto se reporta, no se esconde.

## Backfill: contenido sí, código no

Para cada `buffer_id`, las pesadas acumuladas entre dos `print.persist` consecutivos son
exactamente las de un registro, y el `ts` del `print.persist` es su momento.

Lo que no se puede es saber a qué código corresponde cada uno, porque nunca llegó al
central. El backfill crea `measurement_records` con `origin = 'backfill'`, sus muestras y
su momento, y un código marcado explícitamente como reconstruido — **nunca uno inventado
que pueda confundirse con el del papel**. La búsqueda por código no los alcanza; la
búsqueda por balanza y fecha sí.

Es idempotente por `UNIQUE (edge_id, record_code)`. No reserva muestras en
`record_samples`: identificarlas a posteriori por valor y timestamp tiene la misma
ambigüedad que el camino automático, y adivinar en un registro de laboratorio es peor que
no tener el dato. La reserva rige de la implementación en adelante.

## Salidas

### Reimpresión

`POST /api/records/{code}/emit` con `output_type = 'escpos_print'` y **motivo
obligatorio**. Toma el `rendered_json` guardado y lo manda al edge. Asienta una fila con
`kind = 'reissue'`, su motivo y su momento.

No toca `record_samples`: una reemisión no consume nada, y se pueden hacer todas las
necesarias mientras queden asentadas.

Tres detalles que vienen de la práctica GMP de reimpresión de etiquetas, no de
preferencia:

1. **Motivo obligatorio.** La guía de reimpresión controlada exige que quien reimprime
   declare por qué, y que eso quede en el audit trail. Sin motivo, una reimpresión es
   indistinguible de una copia no controlada.
2. **Cada copia se identifica por separado.** No alcanza con una leyenda de
   "REIMPRESIÓN": el papel lleva el código del registro **más el número de emisión**
   (`LCC01-0000042 · copia 2 de 2026-09-17`). El requisito es que cada impresión sea
   únicamente identificable, justamente para que dos papeles del mismo registro no sean
   confundibles.
3. **Las copias se cuentan.** La pantalla ofrece un conteo de emisiones originales contra
   copias por período, que es lo que una conciliación de impresos necesita.

El edge necesita un cambio acotado: un modo que imprima líneas literales con ese
encabezado, en vez de renderizar desde el buffer.

### Exportación

La exportación a `.xlsx` ya implementada en el Histórico se asienta también como emisión
(`output_type = 'xlsx_export'`) cuando su origen es un registro. Es lo que hace visible
que impresión y exportación son dos salidas de lo mismo.

## Anulación

`POST /api/records/{code}/void`, con motivo obligatorio. Marca `voided_at` y
`void_reason`, y pone `released_at` en sus `record_samples`. Las muestras vuelven a estar
disponibles; el registro sigue consultable y reemitible, con leyenda de anulado.

## UI (`web-ui-v2` únicamente)

### Pantalla nueva `/registros`

Listado sobre el `DataTable` existente: código, balanza, momento, lote, cantidad de
muestras, estado y **cantidad de emisiones**. Búsqueda por código y filtro por rango de
fechas. Por fila: ver el detalle (las líneas tal cual se emitieron y la bitácora de
emisiones con su motivo), reemitir, anular. Hereda la exportación a `.xlsx`.

Un registro con varias emisiones se distingue a simple vista en el listado: es la señal
que una conciliación de impresos necesita para saber dónde mirar.

### Histórico

Con el `id` y el `record_code` que ahora devuelve `get_tag_history`:

- Las filas ya usadas se muestran con su código de registro y no se dejan tildar.
- `history-columns.tsx` abandona el `rowKey` derivado de ordinales.

`print-selected-button.tsx` se reescribe: hoy manda N acciones
`buffer.weights.accumulate` seguidas de un `device.command`; pasa a ser una sola llamada
a `POST /api/records`. Queda bastante más simple, pero es reescritura, no ajuste.

## Deuda asumida: el laboratorio dentro del edge

Este diseño **no** resuelve el acoplamiento de fondo, y conviene dejarlo escrito para que
no se pierda.

`action_orchestrator.rs` conserva 264 líneas que arman un comprobante de laboratorio, un
`std_dev_sample`, un coeficiente de variación y un correlativo de papel — todo como
constantes en Rust, dentro del agente que lee el puerto serie.

El camino correcto no es sacar la impresión del edge, que rompería la autonomía que
salvó las 36 horas del 2026-09-12, sino **sacarle el laboratorio**: que la plantilla y
qué estadísticas calcular bajen en el `runtime_config.signed.json`, el mismo canal
firmado que ya le lleva puertos, baudios y parsers desde el catálogo. El edge queda
genérico y lo específico del laboratorio queda como configuración.

Este diseño lo habilita sin comprometerlo: `rendered_json` guarda líneas ya renderizadas
sin opinar sobre quién las renderizó, y `output_type` admite salidas nuevas sin cambiar
el modelo.

## Modos de fallo

| Situación | Comportamiento |
|---|---|
| Muestra ya usada, camino manual | 409 antes de emitir, con el registro que la tiene. No se emite nada. |
| Muestra ya usada, camino automático | El registro se guarda; el conflicto queda como evento operativo. |
| Impresora falla en el camino manual | `cmd/action/result` anula el registro pendiente y libera las muestras. |
| El edge nunca reporta | Barrido libera los `pending` de más de 15 minutos. |
| Edge sin conexión al emitir | El outbox entrega el reporte al reconectar. |
| Código repetido | `UNIQUE (edge_id, record_code)` lo rechaza; queda como evento operativo. |
| Reinstalación del edge | `uninstall-edge.ps1` deja de borrar `ticket_sequence.db`. |

## Pruebas

**Base:** que el índice parcial rechace una segunda reserva de la misma muestra, y que la
acepte después de anular el primer registro. Es la prueba central del objetivo 2. Que una
reemisión sin motivo sea rechazada por el `CHECK`, y que dos emisiones no puedan compartir
`emission_no` dentro del mismo registro.

**Edge:** que una impresión exitosa genere el `printed_snapshot` y que el audit de
`print.persist` lo lleve adjunto — la prueba que faltaba y que habría evitado que el
mecanismo viviera meses desconectado; impresión de líneas literales con encabezado de
reimpresión; que el código recibido no consuma el correlativo local.

**Central:** reserva exitosa; 409 con el detalle del conflicto; liberación ante emisión
fallida; barrido de pendientes; reconciliación del camino automático con y sin conflicto;
rechazo de código repetido; materialización del audit en un `measurement_records`, y que
un audit sin snapshot se ignore sin romper la ingestión.

**Backfill:** que agrupe correctamente las muestras entre dos `print.persist` consecutivos
del mismo `buffer_id`; que corra dos veces y deje el mismo resultado; que una secuencia
incompleta se saltee dejando constancia, en vez de abortar la corrida entera.

**UI:** filas ya usadas no seleccionables; el 409 se muestra con los códigos en conflicto;
listado, búsqueda por código, reemisión y anulación.

Todo por TDD, como el resto del trabajo reciente en `web-ui-v2`.

## Rollout

1. **Conectar el `print_job_id` en el edge**, para que el `printed_snapshot` empiece a
   emitirse. Es el cambio más chico de todos y el que más urge: cada día que pasa sin él
   es un día de impresiones cuyo código se pierde para siempre. Se despliega con
   `update-edge.ps1` y no cambia nada visible.
2. Migración, handler del audit y backfill en el central. Sin UI. Desde acá el registro
   existe, poblado hacia atrás en contenido y hacia adelante completo, consultable por
   SQL aunque todavía no haya pantalla.
3. Endpoints de consulta, reemisión y anulación, más el modo de líneas literales en el
   edge.
4. Pantalla de registros y cambios del Histórico, que es cuando aparecen la reserva de
   muestras y el bloqueo de las ya usadas.

El orden importa: el paso 1 antes que el 2 porque detiene la pérdida, y el 2 antes que el
3 porque no tiene sentido construir búsqueda sobre una tabla vacía.

## Riesgos abiertos

- **Identificación de muestras en el camino automático.** Resolver por
  `(tag_code, ts, valor)` puede ser ambiguo si dos muestras del mismo tag comparten `ts`
  exacto, que es justamente lo que ocurre en el Histórico. La reconciliación debe resolver
  por orden de llegada y dejar constancia cuando la correspondencia sea dudosa, en vez de
  elegir en silencio.
- **El registro depende de una automatización configurada a mano.** El audit de
  `print.persist` solo existe si el tag tiene esa acción en su `metadata_json`. Un tag con
  impresión pero sin ella emite sin dejar rastro, y nada lo advierte. Antes del backfill
  hay que auditar qué tags con impresión la tienen; a futuro, que el central registre un
  evento operativo cuando vea un `device.command print` sin su `print.persist`.
- **Los registros recuperados no tienen código ni reservan muestras.** Son consultables
  por balanza y fecha, no por número. Deliberado, pero conviene saberlo.
- **El alcance del backfill es `lcc01` y arranca en junio de 2026**, donde empieza
  `operational_events`. Lo anterior no existe.
- **El vocabulario cambia.** En planta se dice "ticket". La UI puede seguir diciéndolo
  donde ayude, pero el esquema y la API hablan de registros: es lo que evita que dentro de
  un año haya que migrar la base para agregar una salida que no sea papel.
- **Sin identidad de usuario no hay atribución.** Este diseño registra qué, cuándo, por
  qué y desde dónde, pero no quién. Si las cabinas están en alcance GxP, eso no alcanza:
  Part 11 pide que cada acción sobre un registro electrónico sea atribuible a una persona.
  Agregar usuarios es un proyecto propio y no se puede colar acá, pero conviene que la
  decisión de postergarlo sea explícita y de quien corresponda, no un efecto lateral de
  que la app todavía no tiene login.
- **Este diseño resuelve el modelo, no el nivel.** Un registro de medición es, en
  términos de ISA-95, una función de nivel 3 sobre un sistema de nivel 2. Construirlo
  dentro del central es lo correcto para este alcance, pero si mañana aparecen órdenes de
  trabajo, recetas o conciliación de lote, la pregunta deja de ser de diseño y pasa a ser
  si corresponde un MES.
