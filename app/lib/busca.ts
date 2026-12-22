// Busca por nome que ignora acento e maiúscula: "agua" acha "Água",
// "alcool" acha "Álcool", "GUARANA" acha "guaraná".
export function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

/** true se `texto` contém `busca` (sem acento, sem maiúscula). Busca vazia = true. */
export function contemBusca(texto: string | null | undefined, busca: string): boolean {
  const b = semAcento(busca)
  return !b || semAcento(texto ?? '').includes(b)
}

/** Mesmo nome, ignorando acento e maiúscula. */
export function mesmoNome(a: string | null | undefined, b: string | null | undefined): boolean {
  return semAcento(a ?? '') === semAcento(b ?? '')
}
