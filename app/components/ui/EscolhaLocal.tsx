'use client'
import { D } from '@/app/lib/theme'

export type Local = 'principal' | 'cozinha'

/**
 * Botões "Principal | Cozinha" — onde a entrada vai ser guardada (ou de onde a
 * saída sai). Mostra quanto já tem em cada lugar.
 */
export default function EscolhaLocal({ valor, onChange, principal, cozinha, unidade, rotulo = 'Onde vai guardar?', cor = '#6366F1' }: {
  valor: Local
  onChange: (l: Local) => void
  principal: number
  cozinha: number
  unidade?: string
  rotulo?: string
  cor?: string
}) {
  return (
    <div style={{ marginBottom: 16 }}>
      <p style={{ color: D.text2, fontSize: 12, fontWeight: 600, margin: '0 0 6px 2px' }}>{rotulo}</p>
      <div role="radiogroup" aria-label={rotulo} style={{ display: 'flex', background: D.input, borderRadius: 16, padding: 4, gap: 4 }}>
        {([
          { local: 'principal' as const, label: 'Principal', qtd: principal },
          { local: 'cozinha' as const, label: 'Cozinha', qtd: cozinha },
        ]).map(({ local, label, qtd }) => {
          const ativo = valor === local
          return (
            <button key={local} type="button" role="radio" aria-checked={ativo} onClick={() => onChange(local)}
              style={{ flex: 1, padding: '10px 8px', borderRadius: 12, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
                background: ativo ? cor : 'transparent', color: ativo ? '#fff' : D.text2,
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
              <span style={{ fontSize: 15, fontWeight: 800 }}>{label}</span>
              <span style={{ fontSize: 12, fontWeight: 600, opacity: 0.85 }}>tem {qtd}{unidade ? ` ${unidade}` : ''}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
