// El panel se abre por http y la IP del servidor. Ahí el navegador no ofrece crypto.randomUUID ni
// navigator.clipboard, que solo existen en https o localhost.

/** Identificador aleatorio (128 bits en hexadecimal). */
export function createId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

/** Copia texto al portapapeles. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  // Con un cuadro de dialogo abierto, el foco no puede salir de el.
  const active = document.activeElement;
  const host = active?.closest("[role=dialog]") ?? document.body;
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  host.append(area);
  area.focus();
  area.select();
  document.execCommand("copy");
  area.remove();
  if (active instanceof HTMLElement) active.focus();
}
