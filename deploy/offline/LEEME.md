# iFASCADA: instalación en una PC sin internet

Este paquete tiene todo lo necesario para que iFASCADA funcione en la PC de destino, sin descargar nada. En esa PC corren el central, la base de datos, la web y el edge que lee los equipos.

## Requisitos de la PC

| | |
|---|---|
| Sistema | Windows 10 22H2 o Windows 11, de 64 bits |
| Memoria | 8 GB como mínimo; se recomiendan 16 GB |
| Disco | 40 GB libres en `C:` |
| BIOS | Virtualización activada (Intel VT-x o AMD-V) |
| Acceso | Una cuenta de Administrador |

Para saber si la virtualización está activada: Administrador de tareas → Rendimiento → CPU → "Virtualización: Habilitado". Si dice "Deshabilitado", hay que activarla en la BIOS antes de seguir.

## 1. Instalar Docker (solo la primera vez)

Abrir PowerShell **como Administrador** en la carpeta del paquete y correr:

```powershell
dism /online /enable-feature /featurename:Microsoft-Windows-Subsystem-Linux /all /norestart
dism /online /enable-feature /featurename:VirtualMachinePlatform /all /norestart
```

**Reiniciar la PC.** Después, otra vez como Administrador:

```powershell
msiexec /i (Get-Item .\prerequisitos\wsl*.msi).FullName /passive
Start-Process .\prerequisitos\DockerDesktopInstaller.exe -Wait -ArgumentList 'install','--quiet','--accept-license','--backend=wsl-2'
```

**Reiniciar de nuevo**, iniciar sesión y abrir Docker Desktop una vez. Si pide iniciar sesión o crear una cuenta, elegir "Skip" o "Continue without signing in". Esperar a que abajo a la izquierda diga "Engine running".

## 2. Instalar iFASCADA

Como Administrador, en la carpeta del paquete:

```powershell
powershell -ExecutionPolicy Bypass -File .\instalar.ps1 -EdgeCode th-mp01
```

Reemplazar `th-mp01` por el código del edge de esta planta. Tiene que existir en algún `.sql` de `central\catalogo\`. Si hay varios edges, se separan con comas: `-EdgeCode edge-a,edge-b`.

El script:

1. Verifica que ningún archivo del paquete se haya dañado al copiarlo.
2. Carga las imágenes de Docker.
3. Crea la base de datos y le carga el catálogo.
4. Levanta el central y la web.
5. Deja el edge instalado como tarea que arranca con Windows.

Tarda entre 5 y 10 minutos. Termina con:

```
Listo.
  Web:      http://127.0.0.1:3001
```

El stack queda en `C:\ifascada\central`. Ahí, el archivo `.env` tiene las claves generadas para esta instalación. **Guardar una copia en un lugar seguro**: sin esas claves no se puede reinstalar sobre los mismos datos.

Si otras PCs de la red de planta tienen que abrir la web, agregar `-AbrirFirewall`.

## 3. Comprobar que funciona

1. Abrir http://127.0.0.1:3001.
2. En **En vivo**, los tags del edge tienen que aparecer con valores y con la hora de lectura.
3. Si un equipo figura sin comunicación, revisar el cable o el puerto COM. Ver el log del edge en `C:\ProgramData\ifascada\edge\logs\edge.err.log`.

## Lo que hay que configurar en una PC aislada

**Que arranque solo después de un corte de luz.** Docker Desktop arranca recién cuando alguien inicia sesión en Windows. Si la PC se reinicia y nadie inicia sesión, el edge sigue leyendo pero el central no guarda nada. Para evitarlo:

1. Configurar el inicio de sesión automático: ejecutar `netplwiz` y desmarcar "Los usuarios deben escribir su nombre y contraseña".
2. En Docker Desktop → Settings → General, dejar marcado "Start Docker Desktop when you sign in to your computer".
3. Si la BIOS lo permite, configurar "Restore on AC power loss" en "Power On".

**La hora.** Sin internet, Windows no ajusta el reloj, que se atrasa o adelanta unos segundos por semana. Todas las fechas del historial salen de ese reloj. Hay que verificar la hora una vez por mes y corregirla a mano. La zona horaria tiene que ser La Paz (UTC-4).

**Los respaldos.** Si el disco falla, se pierde todo lo que no se haya copiado. Para dejar un respaldo diario:

```powershell
C:\ifascada\central\respaldar-base.ps1 -Destino D:\respaldos-ifascada -Programar
```

Conviene que el destino sea otro disco, y además copiar esa carpeta a un USB cada tanto. Las instrucciones para restaurar están al principio de `respaldar-base.ps1`.

## Actualizar a una versión nueva

1. Traer el paquete nuevo en un USB.
2. Correr el mismo comando del paso 2.

El script conserva las claves y los datos, y solo cambia los programas. El historial no se toca.

## Si algo falla

| Síntoma | Causa probable |
|---|---|
| `Docker no respondio en 5 minutos` | Docker Desktop no terminó de arrancar, o falta aceptar su licencia. Abrirlo a mano y reintentar. |
| Docker dice "Virtualization support not detected" | La virtualización está desactivada en la BIOS. |
| Un contenedor no arranca por "permission denied" en un puerto | Windows reservó ese puerto. Verlo con `netsh int ipv4 show excludedportrange protocol=tcp` y reinstalar con otro, por ejemplo `-MqttPort 41884`. |
| El puerto COM no abre (`ERROR_GEN_FAILURE`) | Driver CH340 versión 3.9. Volver a la 3.5. |
| La web abre en esta PC pero no desde otra | Reinstalar con `-AbrirFirewall` y verificar que la red de Windows esté como "Privada". |
| `El paquete no coincide con SHA256SUMS.txt` | La copia al USB se dañó. Volver a copiar el paquete. |

Logs: `docker logs ifascada-central-server`, `docker logs ifascada-web-ui` y `C:\ProgramData\ifascada\edge\logs\`.

La versión exacta instalada (commit y fecha de armado) está en `C:\ifascada\central\version.json`.
