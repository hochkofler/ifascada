"""
Lector de puerto serie para verificar balanzas (y cualquier equipo serie) a mano.

Muestra cada byte que llega, en texto y en hexadecimal, con la hora. Sirve para ver que manda
el equipo antes de configurarlo en el catalogo de iFASCADA.

IMPORTANTE: el puerto lo puede tener UN solo programa a la vez. Si el edge de iFASCADA esta
corriendo, el puerto da "Acceso denegado". Detenerlo antes (PowerShell como Administrador):
    Stop-ScheduledTask ifascada-edge; Stop-Process -Name edge-supervisor,edge-agent -Force
y volver a arrancarlo al terminar:
    Start-ScheduledTask ifascada-edge

Ejemplos:
    leer_com.py                              COM5, 9600 8N1, escucha hasta Ctrl+C
    leer_com.py --baud 2400 --formato 7E1    otra velocidad y paridad
    leer_com.py --enviar "SI\\r\\n" --cada 1   pide el peso cada 1 s (Mettler: SI, Ohaus: P)
    leer_com.py --buscar                     prueba velocidades y paridades comunes
    leer_com.py --buscar --enviar "P\\r\\n"    idem, pidiendo el peso en cada prueba
    leer_com.py --log lecturas.txt           ademas guarda todo en un archivo
"""

import argparse
import codecs
import datetime
import sys
import time

try:
    import serial
except ImportError:
    sys.exit("Falta pyserial. En el paquete va junto a este script (carpeta 'serial').")

VELOCIDADES = [9600, 4800, 2400, 1200, 19200, 38400, 57600, 115200]
FORMATOS = ["8N1", "7E1", "7O1", "8E1", "8O1"]
PARIDAD = {"N": serial.PARITY_NONE, "E": serial.PARITY_EVEN, "O": serial.PARITY_ODD}


def ahora():
    return datetime.datetime.now().strftime("%H:%M:%S.%f")[:-3]


def legible(datos):
    """Texto con los caracteres de control a la vista: \\r, \\n y <XX> para el resto."""
    partes = []
    for b in datos:
        if b == 13:
            partes.append("\\r")
        elif b == 10:
            partes.append("\\n")
        elif 32 <= b <= 126:
            partes.append(chr(b))
        else:
            partes.append("<%02X>" % b)
    return "".join(partes)


def porcentaje_legible(datos):
    if not datos:
        return 0
    ok = sum(1 for b in datos if 32 <= b <= 126 or b in (10, 13))
    return int(100 * ok / len(datos))


def abrir(puerto, baud, formato, dtr, rts):
    bits, paridad, stop = int(formato[0]), PARIDAD[formato[1].upper()], int(formato[2])
    try:
        sp = serial.Serial(
            port=puerto, baudrate=baud, bytesize=bits, parity=paridad, stopbits=stop, timeout=0.1
        )
    except serial.SerialException as e:
        msg = str(e)
        if "Acceso denegado" in msg or "Access is denied" in msg or "PermissionError" in msg:
            sys.exit(
                "No se pudo abrir %s: lo tiene otro programa (probablemente el edge de iFASCADA).\n"
                "Detenerlo como Administrador:\n"
                "  Stop-ScheduledTask ifascada-edge; Stop-Process -Name edge-supervisor,edge-agent -Force"
                % puerto
            )
        sys.exit("No se pudo abrir %s: %s" % (puerto, msg))
    sp.dtr = dtr
    sp.rts = rts
    return sp


def senales(sp):
    return "DSR=%s CTS=%s CD=%s" % (sp.dsr, sp.cts, sp.cd)


def escuchar(args, enviar):
    sp = abrir(args.puerto, args.baud, args.formato, args.dtr, args.rts)
    log = open(args.log, "a", encoding="utf-8") if args.log else None

    def salida(linea):
        print(linea, flush=True)
        if log:
            log.write(linea + "\n")
            log.flush()

    salida(
        "Escuchando %s a %d %s (%s). Ctrl+C para terminar."
        % (args.puerto, args.baud, args.formato.upper(), senales(sp))
    )
    if enviar:
        salida("Enviando %r cada %.1f s" % (enviar, args.cada))
    total = 0
    linea = bytearray()
    proximo_envio = 0.0
    fin = time.time() + args.segundos if args.segundos else None
    try:
        while fin is None or time.time() < fin:
            if enviar and time.time() >= proximo_envio:
                sp.write(enviar)
                proximo_envio = time.time() + args.cada
            datos = sp.read(256)
            if not datos:
                # Sin terminador a la vista: mostrar lo acumulado si quedo quieto.
                if linea:
                    salida("%s  %-50s  hex: %s" % (ahora(), legible(linea), linea.hex(" ")))
                    linea.clear()
                continue
            total += len(datos)
            for b in datos:
                linea.append(b)
                if b == 10 or (b == 13 and not args.solo_lf):
                    salida("%s  %-50s  hex: %s" % (ahora(), legible(linea), linea.hex(" ")))
                    linea.clear()
    except KeyboardInterrupt:
        pass
    finally:
        sp.close()
        salida("Total recibido: %d bytes." % total)
        if log:
            log.close()


def buscar(args, enviar):
    print("Probando %d combinaciones en %s, %.1f s cada una%s." % (
        len(VELOCIDADES) * len(FORMATOS), args.puerto, args.ventana,
        " (enviando %r)" % enviar if enviar else " (solo escucha)"))
    if not enviar:
        print("Si el equipo solo manda al apretar un boton, apretarlo durante la prueba.")
    resultados = []
    for formato in FORMATOS:
        for baud in VELOCIDADES:
            sp = abrir(args.puerto, baud, formato, args.dtr, args.rts)
            time.sleep(0.2)
            sp.reset_input_buffer()
            if enviar:
                sp.write(enviar)
            datos = bytearray()
            fin = time.time() + args.ventana
            while time.time() < fin:
                datos += sp.read(256)
            sp.close()
            pct = porcentaje_legible(datos)
            print("  %s %6d -> %4d bytes, %3d%% legible  %s" % (
                formato, baud, len(datos), pct, legible(datos[:60])), flush=True)
            if datos:
                resultados.append((pct, len(datos), formato, baud))
    if not resultados:
        print("\nNo llego NADA en ninguna combinacion: el equipo no transmite "
              "(apagado, salida desactivada, solo envia con boton, o el cable no es el correcto).")
        return
    resultados.sort(reverse=True)
    pct, n, formato, baud = resultados[0]
    print("\nMejor candidato: %d %s (%d%% legible, %d bytes)." % (baud, formato, pct, n))
    print("Confirmar con: leer_com.py --baud %d --formato %s" % (baud, formato))


def main():
    p = argparse.ArgumentParser(description="Lee un puerto serie y muestra lo que llega.")
    p.add_argument("--puerto", default="COM5")
    p.add_argument("--baud", type=int, default=9600)
    p.add_argument("--formato", default="8N1", help="bits/paridad/stop: 8N1, 7E1, 7O1...")
    p.add_argument("--enviar", help='texto a enviar, con escapes: "SI\\r\\n", "P\\r\\n", "\\x1bP"')
    p.add_argument("--cada", type=float, default=0, help="reenviar cada N segundos (0 = una vez)")
    p.add_argument("--segundos", type=float, default=0, help="duracion (0 = hasta Ctrl+C)")
    p.add_argument("--buscar", action="store_true", help="probar velocidades y paridades comunes")
    p.add_argument("--ventana", type=float, default=2.0, help="segundos por combinacion en --buscar")
    p.add_argument("--sin-dtr", dest="dtr", action="store_false", help="no activar DTR")
    p.add_argument("--sin-rts", dest="rts", action="store_false", help="no activar RTS")
    p.add_argument("--solo-lf", action="store_true", help="cortar lineas solo en \\n, no en \\r")
    p.add_argument("--log", help="guardar tambien en este archivo")
    args = p.parse_args()

    enviar = None
    if args.enviar:
        enviar = codecs.decode(args.enviar, "unicode_escape").encode("latin-1")
        if args.cada <= 0:
            args.cada = 1e9  # una sola vez
    if args.buscar:
        buscar(args, enviar)
    else:
        escuchar(args, enviar)


if __name__ == "__main__":
    main()
