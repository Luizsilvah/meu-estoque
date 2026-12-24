// Motivo gravado no Histórico quando a pessoa pega uma validade que vence
// depois de outra do mesmo lugar e confirma (ver app/components/ModalLotes.tsx).
/** Vira o motivo no Histórico: quem pega a validade fora da ordem fica registrado. */
export function motivoForaDaOrdem(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? `Pegou validade fora da ordem (tinha lote vencendo antes: ${v.trim().slice(0, 40)})` : null
}
