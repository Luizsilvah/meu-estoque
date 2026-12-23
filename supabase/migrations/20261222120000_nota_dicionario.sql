-- Nota fiscal "que aprende".
--
-- nota_dicionario: liga o código que o FORNECEDOR usa na nota (ex.: AR022076 no
-- Atacadão) ao produto do Fluxio. Chave = CNPJ do emitente + código. Na próxima
-- nota do mesmo fornecedor o produto vem certo sem depender da IA acertar o nome.
-- fator: quantas unidades do Fluxio valem 1 unidade da nota (padrão 1).
--
-- produtos.preco_custo_data: data da nota que deu o preço atual. Uma nota mais
-- velha que essa não sobrescreve o preço.

create table if not exists public.nota_dicionario (
  id              uuid primary key default gen_random_uuid(),
  fornecedor_cnpj text not null check (fornecedor_cnpj ~ '^[0-9]{14}$'),
  codigo          text not null check (length(trim(codigo)) > 0),
  descricao       text,
  produto_id      uuid not null references public.produtos(id) on delete cascade,
  fator           numeric not null default 1 check (fator > 0),
  ultimo_preco    numeric check (ultimo_preco >= 0),
  ultima_nota     date,
  atualizado_em   timestamptz not null default now(),
  unique (fornecedor_cnpj, codigo)
);

-- Só a API (service role) mexe; nenhum acesso direto do navegador.
alter table public.nota_dicionario enable row level security;

alter table public.produtos add column if not exists preco_custo_data date;

-- Dicionário inicial, tirado das notas do Atacadão (93.209.765/0536-60) e da
-- Emballa Mix (46.508.295/0001-02). Produto achado pelo nome exato; quando há
-- dois com o mesmo nome, vale o que tem linha no estoque.
with mapa(cnpj, codigo, descricao, nome) as (values
  ('93209765053660', 'AR014853', 'MOLHO SABOR KETCHUP DUSUL MINIS', 'Ketchup'),
  ('93209765053660', 'AR022076', 'LEITE COND.MARAJOARA SEMIDESN.TP', 'Leite condensado'),
  ('93209765053660', 'AR025071', 'AGUA M.INDAIA C/GAS PET', 'Água com gás'),
  ('93209765053660', 'AR039325', 'AGUA M.DIAS DAVILA C/GAS PET', 'Água com gás'),
  ('93209765053660', 'AR004001', 'AGUA M.DIAS DAVILA PET', 'Água mineral'),
  ('93209765053660', 'AR012894', 'REF.H2OH LIMONETO LATA SLEEK', 'H2OH Limoneto 0 açucares'),
  ('93209765053660', 'AR012454', 'REF.ANTARCTICA GUARANA LATA', 'Refri. Guaraná Antarctica lata 350ml'),
  ('93209765053660', 'AR076424', 'REF.COCA COLA ZERO PACK BARCODE', 'Refri. Coca-Cola 0% lata'),
  ('93209765053660', 'AR069788', 'REF.COCA COLA ORG PACK BARCODE LATA', 'Refri. Coca-Cola lata'),
  ('93209765053660', 'AR057006', 'ENERG.MONSTER ULTRA LATA', 'Energético Monster Ultra 473ml'),
  ('93209765053660', 'AR004487', 'ENERG.MONSTER U.FIE MANGO ZERO', 'Energético Monster Manga 0% 473ml'),
  ('93209765053660', 'AR057007', 'ENERG.MONSTER ENERGY LATA', 'Energético Monster Tradicional 473ml'),
  ('93209765053660', 'AR066100', 'ENERG.MONSTER MANGO LOCO LATA', 'Energético Monster Manga 473ml'),
  ('93209765053660', 'AR060306', 'SACO LIXO HIPERROLL COND.200L', 'Saco lixo 200L'),
  ('93209765053660', 'AR063894', 'SACO LIXO EMBALIXO S.ECONOMICO 30L', 'Saco lixo 30L'),
  ('93209765053660', 'AR083726', 'BISC.NESTLE NEGRESCO RECH.ORIGINAL', 'Negresco'),
  ('93209765053660', 'AR091038', 'BISC.LACTA WAFER BIS LEITE PACK', 'Bis'),
  ('93209765053660', 'AR097558', 'AVEIA NESTLE FLOCOS', 'Aveia'),
  ('93209765053660', 'AR043538', 'CEREAL MAT.KELLOGGS SUCRILHOS', 'Sucrilhos'),
  ('93209765053660', 'AR095201', 'LEITE L.VIDA NATVILLE INTEGRAL', 'Leite líquido'),
  ('93209765053660', 'AR027345', 'DET.LIQ.ATOL NEUTRO', 'Detergente'),
  ('46508295000102', '272',  'CESTINHA IMPERIAL C60UND', 'Cestinha'),
  ('46508295000102', '292',  'AMENDOIM GRANULADO 1,01KG', 'Amendoim quebrado'),
  ('46508295000102', '322',  'COBERTURA CHOCOLATE 1.3 KG', 'Cobertura de Chocolate (Selecta)'),
  ('46508295000102', '325',  'COBERTURA KIWI 1.3 KG', 'Cobertura de Kiwi'),
  ('46508295000102', '329',  'COBERTURA MORANGO 1.3 KG', 'Cobertura de Morango (Selecta)'),
  ('46508295000102', '434',  'MESCLA FLOCOS MALTADOS SAB CHOC C4KG', 'Creme Flocos Maltados'),
  ('46508295000102', '446',  'GANACHE CHOC MEIO AMARGO 4KG', 'Creme chocolate meio amargo'),
  ('46508295000102', '697',  'COPO CPP TR LISO 330ML C50UND', 'Copo de milk-shake P (copaza)'),
  ('46508295000102', '698',  'COPO CPP TR 440ML PC50', 'Copo de milk-shake M (copaza)'),
  ('46508295000102', '1294', 'EMB HAMBURG H-1 BRANCA PEQUENA C50UND', 'H1'),
  ('46508295000102', '1297', 'EMB HAMBURG H-2 BRANCA MEDIA C50UND', 'H2'),
  ('46508295000102', '1561', 'GUARDANAPO PEROLA MAX 14X12,5 UND', 'Guardanapo'),
  ('46508295000102', '1634', 'POTE ISOPOR MR3001 STAMPA REDONDO C50UND', 'Cumbuca 300ml'),
  ('46508295000102', '1635', 'POTE ISOPOR MR5001 STAMPA REDONDO C50UND', 'Cumbuca 500ml'),
  ('46508295000102', '1636', 'TAMPA PPOTE MR50001 ISOPOR REDONDO C50UND', 'Tampa cumbuca 500ml'),
  ('46508295000102', '2314', 'TAMPA SUNDAE TPP 6 TRANS 73MM C50 UND', 'Tampa sundae'),
  ('46508295000102', '2519', 'GRANULADO C1KG CROCANTE', 'Granulado'),
  ('46508295000102', '3453', 'CANUDO CS327 SUPER SHAKE C100UND', 'Canudo milk'),
  ('46508295000102', '4661', 'PAZINHA PLASTILANIA SORTIDA C1000UND', 'Pazinha de sorvete')
)
insert into public.nota_dicionario (fornecedor_cnpj, codigo, descricao, produto_id)
select m.cnpj, m.codigo, m.descricao,
       (select p.id from public.produtos p
         left join public.estoque e on e.produto_id = p.id
        where p.nome = m.nome
        order by (e.produto_id is null), p.id
        limit 1)
  from mapa m
 where exists (select 1 from public.produtos p where p.nome = m.nome)
on conflict (fornecedor_cnpj, codigo) do nothing;

-- Sucos: o nome no Fluxio não é fixo, então acha por "suco … uva" / "suco … laranja"
-- (só liga se houver exatamente 1 produto com estoque que case).
with mapa(cnpj, codigo, descricao, padrao) as (values
  ('93209765053660', 'AR067199', 'SUCO NATURAL ONE UVA PET', '%suco%uva%'),
  ('93209765053660', 'AR081969', 'SUCO YULO FRUTAS CITRICAS PET', '%suco%laranja%')
), achados as (
  select m.*, (array_agg(p.id))[1] as produto_id, count(*) as n
    from mapa m
    join public.produtos p on p.nome ilike m.padrao
    join public.estoque e on e.produto_id = p.id
   group by m.cnpj, m.codigo, m.descricao, m.padrao
)
insert into public.nota_dicionario (fornecedor_cnpj, codigo, descricao, produto_id)
select cnpj, codigo, descricao, produto_id from achados where n = 1
on conflict (fornecedor_cnpj, codigo) do nothing;
