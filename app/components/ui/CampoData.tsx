'use client'
// Campo de validade para digitar rápido no celular: teclado só de números e as
// barras entram sozinhas. "060627" → 06/06/2027 · "06062027" → 06/06/2027.
// Ano com 2 dígitos vira 20AA. Troca o <input type="date">, que no celular abre
// um calendário e obriga a passar mês por mês até 2027/2028.
//
// value / onChange usam o mesmo formato do input de data: 'AAAA-MM-DD' (ou ''
// enquanto a data não está completa e válida).
import { useState } from 'react'

type Props = {
  value: string
  onChange: (iso: string) => void
  disabled?: boolean
  style?: React.CSSProperties
  'aria-label'?: string
  /** 'AAAA-MM-DD': datas antes disso aparecem em vermelho (não bloqueia) */
  min?: string
}

function isoParaTexto(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}

function mascara(digitos: string): string {
  const d = digitos.slice(0, 8)
  if (d.length <= 2) return d
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`
}

/** 'DD/MM/AA' ou 'DD/MM/AAAA' → 'AAAA-MM-DD'; inválida ou incompleta → '' */
export function textoParaIso(texto: string): string {
  const d = texto.replace(/\D/g, '')
  if (d.length !== 6 && d.length !== 8) return ''
  const dia = Number(d.slice(0, 2))
  const mes = Number(d.slice(2, 4))
  const ano = d.length === 6 ? 2000 + Number(d.slice(4, 6)) : Number(d.slice(4, 8))
  if (ano < 2000 || ano > 2099 || mes < 1 || mes > 12 || dia < 1) return ''
  const data = new Date(Date.UTC(ano, mes - 1, dia))
  if (data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia) return '' // 31/02 etc.
  return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
}

export default function CampoData({ value, onChange, disabled, style, min, ...resto }: Props) {
  const [texto, setTexto] = useState(() => isoParaTexto(value))
  // value mudou de fora (ex.: escolheu um lote existente) → mostra a data nova
  const [ultimoValue, setUltimoValue] = useState(value)
  if (value !== ultimoValue) {
    setUltimoValue(value)
    if (value !== textoParaIso(texto)) setTexto(isoParaTexto(value))
  }

  const iso = textoParaIso(texto)
  const digitos = texto.replace(/\D/g, '').length
  const invalida = (digitos === 8 && !iso) || (digitos === 6 && !iso)
  const antesDoMin = !!(iso && min && iso < min)

  function mudar(novo: string) {
    const t = mascara(novo.replace(/\D/g, ''))
    setTexto(t)
    // 6 dígitos (DD/MM/AA) já valem; se continuar até 8 (ano completo), corrige.
    const v = textoParaIso(t)
    setUltimoValue(v)
    onChange(v)
  }

  function aoSair() {
    const v = textoParaIso(texto)
    if (v) {
      const formatado = isoParaTexto(v)
      if (formatado !== texto) setTexto(formatado)
    }
    if (v !== value) { setUltimoValue(v); onChange(v) }
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder="dd/mm/aaaa"
      maxLength={10}
      value={texto}
      disabled={disabled}
      aria-label={resto['aria-label'] ?? 'Data de validade'}
      aria-invalid={invalida || undefined}
      onChange={(e) => mudar(e.target.value)}
      onBlur={aoSair}
      style={{
        ...style,
        ...(invalida || antesDoMin ? { border: '1px solid rgba(239,68,68,0.6)', color: '#EF4444' } : {}),
        letterSpacing: 0.5,
      }}
    />
  )
}
