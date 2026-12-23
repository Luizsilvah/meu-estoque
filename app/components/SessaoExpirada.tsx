'use client'
// Se a sessão cair (senha trocada, conta saiu em outro lugar, token revogado),
// as APIs respondem 401 mas a página continua aberta mostrando "Não
// autenticado". Aqui qualquer 401 de /api/ leva de volta para o login.
import { useEffect } from 'react'

export default function SessaoExpirada() {
  useEffect(() => {
    const w = window as typeof window & { __fluxio401?: boolean }
    if (w.__fluxio401) return
    w.__fluxio401 = true
    const original = window.fetch.bind(window)
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const res = await original(...args)
      try {
        if (res.status === 401) {
          const alvo = args[0]
          const url = new URL(typeof alvo === 'string' ? alvo : alvo instanceof URL ? alvo.href : alvo.url, location.href)
          const ehApi = url.origin === location.origin && url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/auth/')
          const naTelaDeLogin = location.pathname.startsWith('/login') || location.pathname.startsWith('/reset-senha')
          if (ehApi && !naTelaDeLogin) location.href = `/login?voltar=${encodeURIComponent(location.pathname)}`
        }
      } catch { /* nunca atrapalha a resposta */ }
      return res
    }
  }, [])
  return null
}
