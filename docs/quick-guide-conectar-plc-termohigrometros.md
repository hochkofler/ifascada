# Guía rápida: conectar la PC al PLC de los termohigrómetros (y cómo revertirlo)

## Contexto

- Los termohigrómetros **no están en la red**: cuelgan del PLC por un puerto serie (DB9). El SCADA no les habla directo, le lee al **PLC** por Ethernet.
- Red del tablero (según el equipo de planta): PLC `192.168.1.1`, HMI `192.168.1.2`, switch propio, **sin DHCP**.
- No conectarse al bus serie de los sensores: el PLC es el maestro de ese bus y un segundo maestro genera colisiones.
- El SCADA ya trae driver `ModbusTCP` (`crates/infrastructure/src/drivers/modbus_tcp.rs`). Si el PLC solo habla su protocolo nativo (S7, EtherNet/IP, FINS, MC), hoy no hay driver.

## Estado original de la PC (antes de tocar nada) — 2026-10-29

Placa `Ethernet` — Realtek PCIe GbE Family Controller — MAC `54-05-DB-F8-3C-01` — GUID `{0ABCFE67-791E-4237-8C38-C63864E59188}`

| Parámetro | Valor original |
|---|---|
| IPv4 | Obtener automáticamente (DHCP **habilitado**) |
| DNS | Automático (sin servidores fijos) |
| Configuración alternativa | **Dirección IP privada automática** (APIPA, `169.254.x.x`) |
| IP fija / gateway fijo | Ninguno |
| Métrica | Automática (35) |

En la red de la empresa la placa toma `192.168.103.x` por DHCP. En el tablero cae a `169.254.x.x` porque nadie le da IP.

## 1. Configurar la PC (una sola vez, requiere administrador)

Se usa la **configuración alternativa** de Windows: en la red de la empresa sigue usando DHCP; en el tablero, como no hay DHCP, usa la IP fija alternativa. No hay que revertir al cambiar de cable.

1. `Win + R` → `ncpa.cpl` → Enter.
2. Clic derecho en **Ethernet** (Realtek) → **Propiedades** (pide admin).
3. Doble clic en **Protocolo de Internet versión 4 (TCP/IPv4)**.
4. Pestaña **General**: dejar **Obtener una dirección IP automáticamente** y **Obtener la dirección del servidor DNS automáticamente** (no tocar).
5. Pestaña **Configuración alternativa** → **Configurada por el usuario**:
   - Dirección IP: `192.168.1.200`
   - Máscara de subred: `255.255.255.0`
   - Puerta de enlace, DNS preferido/alternativo, WINS: **vacíos**
6. Aceptar → Aceptar (o Cerrar).
7. Desenchufar y volver a enchufar el cable del tablero. Puede tardar hasta ~1 min en tomar la alternativa (primero espera a que el DHCP no responda).

Antes del paso 5, confirmar con planta que `192.168.1.200` **no la usa otro equipo** del tablero.

## 2. Verificar (no toca nada)

```powershell
Get-NetIPAddress -InterfaceAlias Ethernet -AddressFamily IPv4 | Select IPAddress, PrefixOrigin
Test-Connection 192.168.1.1 -Count 2   # PLC
Test-Connection 192.168.1.2 -Count 2   # HMI
'502','102','44818','9600','5007' | % { "$_ : " + (Test-NetConnection 192.168.1.1 -Port $_ -WarningAction SilentlyContinue).TcpTestSucceeded }
```

- IP esperada en el tablero: `192.168.1.200`, origen `Manual`/`Dhcp` (es la alternativa).
- Puertos: `502` Modbus TCP · `102` Siemens S7 · `44818` EtherNet/IP (Allen-Bradley) · `9600` Omron FINS · `5007` Mitsubishi MC.
- Con el cable de la empresa: debe volver a `192.168.103.x` por DHCP, como siempre.

## 3. Identificar el PLC y los registros

Pedir a quien programó el PLC (o sacar del proyecto del HMI):

- Marca y modelo del PLC.
- Si tiene **Modbus TCP servidor** habilitado (puerto 502) y el `unit_id`.
- Dirección, tipo y escala de **temperatura** y **humedad** de cada sensor (ej.: holding register 100, `i16`, ×0,1).

## 4. Lectura de prueba (solo lectura)

Con el 502 abierto y el mapa de registros, se leen algunos registros para confirmar valores contra lo que muestra el HMI. **No se escribe nada en el PLC.**

## 5. Alta en el SCADA

- Conexión `ModbusTCP`: `host: 192.168.1.1`, `port: 502`, `unit_id` según el PLC.
- Un tag por magnitud, con el formato `area:dirección:codificación[:word_order][:escala[:offset]]`, por ejemplo `hr:100:i16:0.1`.
- El edge que quede en producción necesita la misma condición de red que esta PC (IP en `192.168.1.x` o un router entre redes) y, si se quiere histórico continuo, correr 24/7.

---

## Reversión (volver la placa Ethernet a como estaba)

Usar si algo no anda por cable en la red de la empresa, o al terminar la prueba.

### Opción A — interfaz (recomendada)

1. `Win + R` → `ncpa.cpl` → clic derecho **Ethernet** → **Propiedades** (admin).
2. **Protocolo de Internet versión 4 (TCP/IPv4)** → Propiedades.
3. Pestaña **General**: confirmar **Obtener una dirección IP automáticamente** y **Obtener la dirección del servidor DNS automáticamente**.
4. Pestaña **Configuración alternativa** → marcar **Dirección IP privada automática**.
5. Aceptar → Aceptar.
6. Renovar:
   ```powershell
   ipconfig /release Ethernet
   ipconfig /renew Ethernet
   ```

### Opción B — si por error se puso IP fija en la pestaña General (PowerShell como administrador)

```powershell
Get-NetIPAddress -InterfaceAlias Ethernet -AddressFamily IPv4 -PrefixOrigin Manual -ErrorAction SilentlyContinue | Remove-NetIPAddress -Confirm:$false
Get-NetRoute -InterfaceAlias Ethernet -AddressFamily IPv4 -DestinationPrefix 0.0.0.0/0 -ErrorAction SilentlyContinue | Remove-NetRoute -Confirm:$false
Set-NetIPInterface -InterfaceAlias Ethernet -Dhcp Enabled
Set-DnsClientServerAddress -InterfaceAlias Ethernet -ResetServerAddresses
ipconfig /renew Ethernet
```

### Verificar que quedó como el original

```powershell
Get-NetIPInterface -InterfaceAlias Ethernet -AddressFamily IPv4 | Select Dhcp          # Enabled
Get-NetIPAddress  -InterfaceAlias Ethernet -AddressFamily IPv4 | Select IPAddress, PrefixOrigin
```

- En la red de la empresa: `192.168.103.x`, origen `Dhcp`.
- Desconectado o en el tablero: `169.254.x.x`, origen `WellKnown` (comportamiento original).

### Último recurso

`Configuración → Red e Internet → Estado → Restablecimiento de red`. Reinstala **todas** las placas y borra VPN/adaptadores virtuales (Fortinet, VMware, VirtualBox, Hyper-V/WSL), hay que reconfigurarlos después. Solo si las opciones A y B no alcanzan.
