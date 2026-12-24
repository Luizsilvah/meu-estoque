// Lista única das funções do app (botões da tela inicial). É a fonte de verdade
// para o menu (app/page.tsx), para a tela de usuários (app/admin/usuarios) e
// para a trava das páginas no proxy (proxy.ts) — botão novo entra AQUI.
//
// Cada função tem a sua própria chave em perfis.permissoes (jsonb). As chaves
// compras-quinta e validades-divergentes são novas: antes reaproveitavam a
// permissão de estoque e de conferência. Para ninguém perder acesso sem
// migração de dados, se a chave não existir no jsonb ela herda o valor da
// permissão antiga (herdaDe). Quando o admin salva o usuário, a chave nova
// passa a ser gravada explicitamente.

export type GrupoFuncao = 'Estoque' | 'Compras' | 'Validades' | 'Equipe e chat' | 'Relatórios'

export type Funcao = {
  id: string
  nome: string
  emoji: string
  descricao: string
  href: string
  /** Página travada no proxy por esta função, quando difere do href (ex.: href com ?aba=). */
  rota?: string
  grupo: GrupoFuncao
  /** Valor inicial ao criar um funcionário novo. */
  padrao: boolean
  /** Chave(s) antiga(s) usada(s) quando a chave desta função ainda não existe no
   *  jsonb. Com mais de uma, basta ter qualquer uma delas. */
  herdaDe?: string | string[]
  /** Chaves de funções antigas que foram juntadas nesta: true em qualquer uma
   *  (ou na própria) libera. Ao salvar, recebem o mesmo valor da principal
   *  (sincronizarAliases), senão não daria para desligar a função. */
  alias?: string[]
  /** Só admin — não aparece como interruptor para funcionário. */
  somenteAdmin?: boolean
  /** Tem permissão e trava de página, mas não aparece como botão no menu. */
  foraDoMenu?: boolean
  /** Visual de destaque do botão no menu. */
  gradient?: string
  shadow?: string
}

export const GRUPOS: GrupoFuncao[] = ['Estoque', 'Compras', 'Validades', 'Equipe e chat', 'Relatórios']

// Ordem = ordem original dos botões no menu (o funcionário vê nesta ordem).
export const FUNCOES: Funcao[] = [
  { id: 'estoque',       href: '/estoque',       emoji: '📦', nome: 'Estoque',       grupo: 'Estoque', padrao: true,  descricao: 'Ver e cadastrar produtos',
    gradient: 'linear-gradient(145deg,#7C3AED,#4C1D95)', shadow: '0 4px 20px rgba(124,58,237,0.25)' },
  { id: 'movimentacao',  href: '/movimentacao',  emoji: '🔄', nome: 'Movimentação',  grupo: 'Estoque', padrao: true,  descricao: 'Registrar entradas e saídas',
    gradient: 'linear-gradient(145deg,#2563EB,#1E40AF)', shadow: '0 4px 20px rgba(37,99,235,0.25)' },
  // Tela só de saída, para o dia a dia. Herda de Movimentação enquanto a chave
  // não existir (quem já movimenta continua vendo); grava pela mesma rota.
  { id: 'saida',         href: '/saida',         emoji: '📤', nome: 'Dar saída',     grupo: 'Estoque', padrao: true,  herdaDe: 'movimentacao', descricao: 'Baixar produto do estoque, rápido' },
  { id: 'historico', href: '/historico', emoji: '📋', nome: 'Histórico', grupo: 'Relatórios', padrao: true,  descricao: 'Movimentações registradas' },
  { id: 'chat',   href: '/chat',           emoji: '💬', nome: 'Chat IA', grupo: 'Equipe e chat', padrao: true,  descricao: 'Conversar com a equipe e a IA' },
  { id: 'transferencia', href: '/transferencia', emoji: '↔️', nome: 'Transferência', grupo: 'Estoque', padrao: true,  descricao: 'Mover entre principal e cozinha' },
  // Herda de Movimentação OU Transferência enquanto a chave não existir. A rota
  // de lançamento confere item a item a permissão do tipo (entrada/saída/transf.).
  { id: 'lancamento-rapido', href: '/lancamento-rapido', emoji: '⚡', nome: 'Lançamento rápido', grupo: 'Estoque', padrao: true, herdaDe: ['movimentacao', 'transferencia'], descricao: 'Anotar o dia e lançar tudo de uma vez' },
  { id: 'precos',        href: '/precos',         emoji: '💲', nome: 'Preços',         grupo: 'Compras', padrao: false, somenteAdmin: true, descricao: 'O que subiu e o que baixou' },
  { id: 'nota',          href: '/nota',           emoji: '📷', nome: 'Lançar nota',    grupo: 'Compras', padrao: false, descricao: 'Dar entrada pela nota fiscal' },
  { id: 'equipe', href: '/admin/usuarios', emoji: '👥', nome: 'Equipe',  grupo: 'Equipe e chat', padrao: false, somenteAdmin: true, descricao: 'Usuários e permissões' },
  { id: 'codigos',       href: '/codigos',       emoji: '🔢', nome: 'Etiquetas',       grupo: 'Estoque', padrao: false, descricao: 'Gerenciar códigos de barras' },
  // Relatório e Gráficos são abas da mesma página /relatorio: cada aba aparece
  // só para quem tem a permissão dela, e a página abre para quem tiver qualquer uma.
  { id: 'relatorio', href: '/relatorio', emoji: '📊', nome: 'Relatório', grupo: 'Relatórios', padrao: false, descricao: 'Relatório do estoque' },
  { id: 'graficos',  href: '/relatorio?aba=graficos', rota: '/relatorio', emoji: '📈', nome: 'Gráficos', grupo: 'Relatórios', padrao: false, descricao: 'Gráficos de consumo' },
  { id: 'conferencia',   href: '/conferencia',   emoji: '✅', nome: 'Conferência',   grupo: 'Estoque', padrao: false, descricao: 'Contar e ajustar o estoque' },
  { id: 'scanner',       href: '/scanner',       emoji: '🔍', nome: 'Scanner',       grupo: 'Estoque', padrao: true,  descricao: 'Buscar produto pelo código de barras' },
  // Checklist + Compras da quinta viraram a tela Compras (/compras). id antigo
  // mantido; quem tinha 'checklist' OU 'compras-quinta' continua vendo.
  // /checklist e /compras-quinta redirecionam para /compras.
  { id: 'compras-quinta', href: '/compras', emoji: '🛒', nome: 'Compras', grupo: 'Compras', padrao: true, alias: ['checklist'], herdaDe: 'estoque', descricao: 'O que comprar, por fornecedor' },
  // id antigo mantido para não perder as permissões já salvas; a página agora é
  // /validades (abas Vencendo, Divergentes e Sem validade). /validades-divergentes redireciona.
  { id: 'validades-divergentes', href: '/validades', emoji: '📅', nome: 'Validades', grupo: 'Validades', padrao: false, herdaDe: 'conferencia', descricao: 'Vencendo, divergentes e sem validade' },
  // Balcão: lista + leitor de código, retirada/transferência/entrada numa tela
  // só (os botões seguem as permissões de Movimentação, Dar saída e Transferência).
  { id: 'balcao', href: '/balcao', emoji: '🏪', nome: 'Balcão', grupo: 'Estoque', padrao: false, descricao: 'Bipar e lançar numa tela só' },
  // Sem botão: liga para o usuário já abrir no Balcão (tela inicial). Desligou, volta ao menu.
  { id: 'inicio-balcao', href: '/balcao', emoji: '🏪', nome: 'Abrir direto no Balcão', grupo: 'Estoque', padrao: false, foraDoMenu: true, descricao: 'A tela inicial vira o Balcão' },
  // Sem botão no menu: só interruptor na tela de usuários + trava no proxy.
  { id: 'cadastrar', href: '/cadastro', emoji: '➕', nome: 'Cadastro', grupo: 'Estoque', padrao: false, herdaDe: 'estoque', foraDoMenu: true, descricao: 'Cadastrar produtos e fornecedores' },
]

export type Permissoes = Record<string, boolean>

/** Funções que o admin pode ligar/desligar por funcionário. */
export const FUNCOES_CONFIGURAVEIS = FUNCOES.filter((f) => !f.somenteAdmin)

/** Mesma regra no menu, na tela de usuários e no proxy. */
export function podeAcessar(funcao: Funcao, perfil: string | null | undefined, permissoes: Permissoes | null | undefined): boolean {
  if (perfil === 'admin') return true
  if (funcao.somenteAdmin) return false
  const chaves = [funcao.id, ...(funcao.alias ?? [])]
  if (chaves.some((id) => permissoes?.[id] === true)) return true
  if (chaves.some((id) => typeof permissoes?.[id] === 'boolean')) return false
  const antigas = funcao.herdaDe == null ? [] : Array.isArray(funcao.herdaDe) ? funcao.herdaDe : [funcao.herdaDe]
  return antigas.some((id) => permissoes?.[id] === true)
}

/**
 * Valor efetivo de cada função configurável para um funcionário (já com a
 * herança aplicada). Chaves que não são funções (ex.: dashboard, cadastrar)
 * são mantidas como estão, para não sumirem do jsonb ao salvar.
 */
export function permissoesEfetivas(permissoes: Permissoes | null | undefined): Permissoes {
  const resultado: Permissoes = { ...(permissoes ?? {}) }
  for (const f of FUNCOES_CONFIGURAVEIS) resultado[f.id] = podeAcessar(f, 'funcionario', permissoes)
  return resultado
}

/**
 * Antes de gravar: as chaves alias (ex.: checklist) recebem o valor da função
 * principal (compras-quinta). Sem isso, desligar Compras de alguém com
 * checklist: true gravado não teria efeito.
 */
export function sincronizarAliases(permissoes: Permissoes | null | undefined): Permissoes | null | undefined {
  if (!permissoes || typeof permissoes !== 'object') return permissoes
  const resultado: Permissoes = { ...permissoes }
  for (const f of FUNCOES) {
    const valor = resultado[f.id]
    if (typeof valor !== 'boolean') continue
    for (const a of f.alias ?? []) resultado[a] = valor
  }
  return resultado
}

export function permissoesPadrao(): Permissoes {
  return Object.fromEntries(FUNCOES_CONFIGURAVEIS.map((f) => [f.id, f.padrao]))
}

/**
 * Funções cuja página é o caminho informado (ou um subcaminho dele). Pode vir
 * mais de uma quando a página é compartilhada (ex.: /relatorio = Relatório +
 * Gráficos); o acesso é liberado se o usuário tiver qualquer uma delas.
 */
export function funcoesDaRota(pathname: string): Funcao[] {
  return FUNCOES.filter((f) => {
    const rota = f.rota ?? f.href
    return pathname === rota || pathname.startsWith(rota + '/')
  })
}
