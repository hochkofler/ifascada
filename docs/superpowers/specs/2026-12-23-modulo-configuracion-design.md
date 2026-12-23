# Módulo de configuración

**Estado:** aprobado el 2026-12-23, sin implementar.
**Fecha:** 2026-12-23.

Leyenda: **[Equipo]** = decidido por el equipo. **[Propuesta]** = decisión de este diseño, corregible.

## Intención

Registrar conexiones, equipos y tags desde el panel web, sin escribir SQL, y ver en el mismo
lugar si cada conexión quedó funcionando. **[Equipo]**

Hoy cada equipo se carga con un `.sql` a mano (ejemplo:
`crates/central-server/migrations/0022_prd01_scale_test_com3.sql`). La API no tiene escritura de
catálogo y la pantalla de Conexiones no muestra tags ni si el edge tomó la última configuración.

## Objetivos

1. Crear y editar conexiones, equipos y tags en un árbol técnico. **[Equipo]**
2. Guardar un equipo que ya funciona como plantilla y crear otros a partir de ella. **[Equipo]**
3. Actualizar equipos existentes desde una versión nueva de su plantilla, con vista previa. **[Equipo]**
4. Publicar los cambios a un edge de forma explícita y saber si los aplicó.
5. Ver el estado de cada conexión, equipo y tag dentro del mismo árbol.

## Fuera de alcance

- Probar una dirección o ver la trama cruda antes de aplicar. Requiere una función nueva en el
  edge; es la etapa siguiente.
- Importar desde Excel o CSV.
- Usuarios, roles y login completo.
- Editor visual de automatizaciones e impresión. Se conservan y se editan como JSON.
- Alta de sitios, líneas, áreas y celdas.
- Alertas por edges apagados: los edges funcionan bajo solicitud y estar apagado es normal.

## Lo que no puede pasar

- Que una edición a medio hacer llegue a un equipo en producción.
- Que un error en una plantilla cambie equipos existentes sin que alguien lo confirme.
- Que se pierda el historial de un tag, o que quede repartido entre dos códigos.
- Que aplicar deje apagado un edge sin supervisor.
- Que guardar desde el panel borre claves de `metadata_json` que el formulario no conoce.

## Enfoques considerados

| Enfoque | A favor | En contra |
|---|---|---|
| Asistente por plantilla | Rápido para equipos repetidos | Alguien debe definir cada plantilla |
| Árbol técnico, estilo Kepware | Sirve para cualquier equipo | Exige conocer direcciones, tramas y regex |
| Planilla Excel | Cargas grandes | Incómoda para cambios chicos, sin seguimiento |

**Elegido [Equipo]:** los dos primeros juntos. El árbol es la base y las plantillas se crean a
partir de equipos hechos en él.

Referencias: asistente multi-instancia de Ignition (numeración y vista previa), Neuron (estado de
ejecución separado del estado de conexión), AVEVA System Platform (cambios pendientes de desplegar).

## Pantalla

Módulo de navegación nuevo, «Configuración», en `web-ui-v2`, con dos páginas: **Equipos** y
**Plantillas**. La pantalla de Conexiones actual sigue igual.

```text
Configuración › Equipos                         [+ Agregar equipo]
┌ Edges ───────────┬ th-mp01 ─ 3 cambios sin aplicar [Revisar y aplicar]
│ ● lcc01          │ PLC-TH-MP  S7  192.168.103.249  ● Conectado
│ ● th-mp01   (3)  │ ┌ Equipo ─┬ Tag ─────┬ Dirección ┬ Valor ──┐
│ ○ prd01 apagado  │ │ TH-B01  │ Temp     │ VD8036    │ 22,4 °C │
│                  │ │ TH-B02  │ Temp     │ VD8040    │ sin aplicar
└──────────────────┴─┴─────────┴──────────┴───────────┴─────────┘
```

- **Edges:** se pueden crear y editar (código, nombre, sitio). Instalar el agente en la PC sigue
  siendo un paso aparte.
- **Conexión:** formulario según driver: `S7`, `ModbusTCP`, `ModbusRTU`, `SerialAscii` y
  `Simulator`. Los valores por defecto son los del driver.
- **Equipo:** código, nombre y, en `ModbusRTU`, el número de esclavo.
- **Tag:** nombre, dirección, tipo, unidad, modo de actualización e intervalo. La dirección se
  arma con campos (área, posición, tipo, escala) y muestra el texto resultante, que también se
  puede escribir directamente.
- **Avanzado:** el JSON completo de `metadata_json`. Al guardar un formulario se modifican solo
  las claves que ese formulario maneja; las demás quedan intactas.

### Seguimiento

El estado se muestra por separado en cada nivel, para distinguir dónde está el problema:

| Nivel | Estados |
|---|---|
| Edge | reporta / apagado / nunca reportó |
| Configuración del edge | al día / cambios sin aplicar / aplicando / esperando reinicio / no aplicada |
| Conexión | conectada / con falla (con motivo) / sin datos del edge / sin aplicar / desactivada |
| Tag | valor, calidad y hora / sin datos / sin aplicar / desactivado |

Si el edge está apagado, la conexión y los tags muestran «sin datos del edge», no el último estado
como si fuera vigente. Es la misma regla de `connection-rows.ts`. Una conexión recién creada debe
aparecer aunque no tenga fila en `connection_current_state`.

**Motivo de la falla [Propuesta]:** hoy el edge informa que una conexión falló, pero no por qué; el
error queda solo en su log. Se agrega un campo opcional `reason` a ese mensaje. Los agentes sin
actualizar siguen funcionando y el panel muestra «con falla, sin detalle: este edge necesita
actualizarse».

## Borrador y publicación [Propuesta]

**Problema:** `build_runtime_payload_from_db` entrega el catálogo en vivo, y el edge toma la
configuración remota cada vez que arranca. Si alguien está editando y se corta la luz, el edge
arrancaría con el cambio a medias.

**Solución:** las tablas del catálogo pasan a ser el borrador. El edge recibe la última versión
publicada, guardada en una tabla nueva, `edge_config_versions`: edge, número de versión,
`payload_json`, `config_hash`, autor, comentario y fecha.

- Con versiones publicadas, `config/check`, `config/runtime` y `enroll` usan la última, aunque no
  tenga conexiones.
- Sin versiones publicadas, el comportamiento es el actual.
- Antes de la primera edición de un edge desde el panel se guarda automáticamente la configuración
  vigente como versión 1. Si el edge no tenía conexiones, la versión 1 es vacía. Así no recibe el
  archivo de ejemplo de `CENTRAL_EDGE_RUNTIME_CONFIG_PATH`.
- Los cambios hechos por SQL después de eso aparecen como cambios sin aplicar.
- «Cambios sin aplicar» es la diferencia entre el payload que se armaría ahora y el publicado.
- El borrador es uno por edge y compartido. Cada guardado comprueba que el registro no haya
  cambiado desde que se abrió; si cambió, avisa y no lo pisa.

### Revisar y aplicar

1. El panel muestra altas, cambios y desactivaciones, con el valor anterior y el nuevo.
2. Avisa que el edge se reiniciará y que **todas** sus conexiones se interrumpirán unos segundos.
3. El central valida el borrador completo. Con errores, no publica.
4. En una sola transacción guarda la versión y encola un reinicio en `edge_control_command`, el
   mismo camino que usa `POST /api/edges/reset`. No usa `config/apply` por MQTT, que cierra el
   proceso aunque no haya quien lo levante.
5. Queda **aplicada** cuando el `config_hash` del latido del edge coincide con el publicado.

| Situación | Qué muestra |
|---|---|
| El supervisor recibió la orden | «Aplicando» |
| Edge encendido, orden sin recibir tras 60 s | «Esperando reinicio: este edge no tiene supervisor activo, reinícialo en la PC» |
| Edge apagado y orden sin completar | «Se aplicará cuando el edge encienda» |
| Orden completada y, tras 3 minutos, no hay latido con el hash publicado | «No aplicada», con el último hash informado y la opción de volver a la versión anterior |

La última fila tiene prioridad sobre «edge apagado». El supervisor confirma la orden aunque el
agente muera al arrancar, y un agente que no arranca tampoco envía latidos. Como el agente consulta
al central en cada arranque, volver a la versión anterior también lo recupera en ese caso.

**Volver a una versión anterior** publica su payload como una versión nueva y encola el reinicio.
No modifica el borrador: las diferencias quedan como cambios sin aplicar.

## Plantillas

**Copias independientes [Equipo]:** cambiar una plantilla no modifica ningún equipo ya creado.

### Crear una plantilla

Desde un equipo del árbol, «Guardar como plantilla». Dos alcances:

- **Equipo:** crea el equipo y sus tags sobre una conexión existente. Ejemplo: termohigrómetros
  que comparten un PLC.
- **Conexión completa:** crea conexión, equipos y tags. Ejemplo: una balanza con su puerto COM.

La persona define los **datos que cambian** (texto o número) y en qué campos se usan. Se guardan con
llaves dobles, porque las simples ya se usan en `pipeline.format` (`{value} {unit}`):

```text
Código       TH-B{{id:2}}                  → TH-B01
Temperatura  v:{{8032+4*id}}:f32           → v:8036:f32
```

Solo se admiten el dato tal cual, relleno con ceros (`id:2`) y la forma `base + paso * dato`. En la
pantalla se ingresan como «valor inicial» y «paso», sin escribir la fórmula. La vista previa muestra
tres ejemplos y debe reproducir el equipo original; si no lo hace, señala qué campo difiere.

Las expresiones también valen dentro del JSON avanzado, incluidas las automatizaciones. Si el equipo
de origen tiene automatizaciones, el panel lo avisa: referencias como el buffer de impresión deben
variar o quitarse, para que dos balanzas no compartan el mismo.

El equipo de origen queda vinculado a la versión 1.

### Editar una plantilla [Propuesta]

En la página Plantillas, con los mismos formularios del árbol y la vista previa. Se pueden cambiar
campos y expresiones, y agregar o quitar tags. No se edita volviendo a guardar un equipo encima.

### Vincular equipos existentes [Propuesta]

Un equipo cargado antes, por ejemplo por SQL, se puede vincular: se elige la plantilla y se
completan sus datos. El panel muestra las diferencias y las registra como ajustes propios del
equipo. Vincular no cambia su configuración. Los tags se emparejan por código y, si no coincide, a mano.

### Usar una plantilla

«Agregar equipo» → plantilla → edge y conexión → datos → vista previa → guardar en el borrador. Un
dato numérico acepta un rango (`1-9`) o una lista (`1,3,5`) y crea un equipo por valor. La vista
previa permite corregir celdas y marca los errores en la celda. Se guardan todos o ninguno.

### Actualizar desde la plantilla

Guardar cambios en una plantilla crea una versión nueva; las anteriores no se modifican. Cada equipo
recuerda plantilla, versión y datos usados. Si hay una versión más nueva, muestra «Actualización
disponible» y se puede aplicar a uno o a varios equipos.

Lo que se actualiza es todo lo que creó la plantilla. En una de «conexión completa» eso incluye la
trama, la regex y los tiempos de la conexión. Los datos propios, como el puerto COM, no cambian. Si
la versión nueva pide un dato que no existía, se completa antes de la vista previa.

Se comparan tres valores: el de la versión original, el actual del equipo y el de la versión nueva.

| Caso | Resultado propuesto |
|---|---|
| La plantilla cambió y el equipo no fue ajustado | Toma el valor nuevo |
| El equipo fue ajustado y la plantilla no cambió | Conserva el ajuste |
| Cambiaron ambos | Conserva el ajuste y lo marca; la persona elige |
| Tag nuevo en la plantilla | Se agrega |
| Tag quitado de la plantilla | Se desactiva, no se borra |

Los códigos de tags y equipos no cambian en una actualización. El resultado va al borrador y se
aplica como cualquier otro cambio.

## Reglas del catálogo

- **Códigos inmutables.** `connection_code`, `device_code` y `tag_code` no se editan una vez
  publicados: el historial se guarda por `tag_code`. El nombre visible sí se puede cambiar.
- **`tag_code` único en todo el central** para los tags nuevos. La base solo exige que sea único por
  equipo, pero `/api/tags/:tag_code/history` busca por código y mezclaría dos series.
- **`tag_code_canonical`** se propone a partir del contexto y el equipo, y se valida con `naming.rs`.
- **Desactivar en vez de borrar.** Lo desactivado no se envía al edge y conserva su historial. Solo
  se borra lo que nunca se publicó. Los tags usan el `enabled` existente; conexiones y equipos
  necesitan uno. Hoy un tag con `enabled: false` se envía igual y no se encontró código del edge que
  lo respete, así que el central debe omitirlo.
- **Validación en el central** antes de publicar: dirección con el formato del driver, regex válida,
  puertos COM no repetidos en un edge, esclavos Modbus no repetidos en una conexión, intervalos
  positivos y campos obligatorios. Según el error, falla solo esa conexión (regex o puerto) o
  no arranca el agente completo (driver no soportado, tipo de valor o modo de actualización
  inválidos). La gramática de direcciones debe ser la misma
  que usa el edge, no una segunda implementación.
- **Conexiones con driver no soportado** (por ejemplo, la fila de la impresora) se muestran en
  solo lectura.

## Acceso [Propuesta]

El panel no tiene login. Ver sigue siendo libre; toda escritura del módulo exige una clave de
edición.

- Se define en el central con `CENTRAL_CONFIG_EDIT_KEY`. Sin ella, la edición está deshabilitada.
- El panel pide nombre y clave, los guarda hasta cerrar la pestaña y los envía en cada escritura. El
  central valida la clave; ocultar botones no alcanza.
- Cada cambio, publicación y vuelta atrás registra nombre, fecha y diferencia.
- **Límite conocido:** la clave es compartida, el nombre es declarado y por HTTP viaja sin cifrar.
  Evita cambios accidentales o casuales; no reemplaza un login.

## Restricciones

- Los agentes ya instalados deben seguir funcionando. Al protocolo solo se le agregan campos
  opcionales: el motivo de falla y, en el latido, la versión y los drivers que soporta el agente.
- Publicar un driver que el agente no tiene impide que arranque. Si el edge informa sus drivers y
  falta uno, no se publica. Si no los informa, se publica sin aviso para los drivers que ya usa y se
  pide confirmación para uno nuevo.
- El driver S7 (`crates/infrastructure/src/drivers/s7.rs`) aún no está en git y debe integrarse antes.
- Una migración nueva debe sumarse a la lista de `docker/db-seed.sh` y ser reaplicable. El número
  0022 ya está ocupado.
- `ApiState` comparte un solo cliente de Postgres; publicar y crear en lote necesitan transacciones.
- La interfaz usa los componentes y textos traducibles (`es`, `en`) de `web-ui-v2`.

## Etapas

1. **Árbol y publicación:** alta, edición, clave, validación, versiones, aplicar, volver atrás y
   seguimiento. Ya reemplaza la carga por SQL.
2. **Plantillas:** crear, editar, usar, vincular y actualizar.
3. **Más adelante, con diseño propio:** probar antes de aplicar e importar planillas.

Las etapas 1 y 2 están cubiertas por este documento, cada una con su plan.

## Cómo sabremos que funciona

1. Dar de alta una balanza como la de `0022` desde el panel, sin SQL, y ver su peso.
2. En una base de prueba con solo TH-B01, guardarlo como plantilla y crear los ids 2 a 9 en una
   operación, con las mismas direcciones que tienen en la base local.
3. Reiniciar un edge con cambios sin aplicar: arranca con la versión publicada.
4. Aplicar en un edge sin supervisor: sigue funcionando y el panel explica qué falta.
5. Editar y aplicar en un edge con automatizaciones: el payload conserva las que no se tocaron.
6. Publicar una configuración que impide arrancar al agente: el panel la marca «No aplicada» y
   volver a la versión anterior lo recupera.
7. Cambiar una plantilla: ningún equipo cambia hasta usar «Actualizar desde la plantilla».

## A criterio de quien construye

Forma de la API, estructura de tablas más allá de lo indicado, componentes, cómo compartir la
gramática de direcciones entre central y edge, manejo de transacciones y estrategia de pruebas.

## Ajuste tras la primera prueba (2026-12-23): historial con cambios y restaurar de verdad

**Por qué.** En la primera prueba se volvió de la versión 3 a la 2 (quedó como 4). El borrador
conservaba los cambios de la 3, el panel mostró «1 cambio sin aplicar» y al aplicarlo se deshizo la
vuelta: la 5 quedó idéntica a la 3. Además, el historial no decía qué cambió en cada versión.

**Decidido por el usuario:** el historial muestra los cambios, y volver a una versión restaura también
el borrador.

**Enfoques.** (A, elegido) restaurar el borrador y avisar qué se pierde. (B, descartado) conservarlo y
advertir al aplicar: menos trabajo, pero sigue siendo fácil deshacer la vuelta sin querer.

- Cada versión guarda, además del payload, una copia del catálogo (`catalog_json`): el payload no
  tiene nombres de equipos, códigos canónicos, unidades ni lo desactivado.
- `GET …/versions/:v/changes`: cambios contra la versión anterior, y aparte los que no van al edge.
- `GET …/versions/:v/rollback-preview`: qué cambia en el edge y qué cambios sin aplicar se pierden.
  Su `draft_hash` viaja en la vuelta atrás: si alguien editó entretanto, responde `draft_changed`.
- Restaurar no borra: lo creado después de esa versión queda desactivado.
- Una versión sin copia (guardada antes de este cambio) vuelve como hasta ahora, y el panel lo dice.
- «Editar como JSON» pasa a una sección visible, «Configuración avanzada», y en un alta muestra los
  valores del formulario en vez de `{}`.
