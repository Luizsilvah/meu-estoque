import { createSupabaseServer } from '../../../lib/supabase-server'

export async function POST() {
  const supabase = await createSupabaseServer()
  // 'local': sai só deste aparelho. O padrão ('global') derrubava a mesma conta
  // em todos os celulares — ruim com um login de loja usado por várias pessoas.
  await supabase.auth.signOut({ scope: 'local' })
  return Response.json({ ok: true })
}
