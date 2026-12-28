# Fluxio

Sistema web de gestão de estoque para pequenos negócios, em uso real numa loja de alimentação. Funciona no celular como aplicativo (PWA) e lê código de barras pela câmera ou por leitor.

**App:** [meu-estoque-swart.vercel.app](https://meu-estoque-swart.vercel.app) (acesso só para usuários cadastrados)

![Estoque, início e lista de compras](docs/telas-1.png)

![Balcão, gráficos e histórico](docs/telas-2.png)

*Telas com dados de exemplo.*

## O problema

A loja precisava saber o que tinha em estoque, o que estava para vencer e o que comprar na semana, sem depender de papel ou da memória de quem estava no turno. O Fluxio nasceu dessa rotina e foi sendo ajustado com o uso da equipe.

## Funcionalidades

**Estoque**
- Entrada, saída e transferência entre o estoque principal e a cozinha
- Balcão: bipa o produto e lança numa tela só
- Lançamento rápido, para anotar o dia e registrar tudo de uma vez
- Conferência, para contar e ajustar o estoque
- Etiquetas com código de barras

**Compras e validades**
- Lista de compras por fornecedor, calculada pelo consumo médio, pelo mínimo e pelo máximo de cada produto
- Entrada pela foto da nota fiscal, lida com a API do Claude
- Validade por lote, com aviso do que está para vencer
- Histórico de preços, para ver o que subiu e o que baixou

**Equipe e relatórios**
- Login com permissão por função, definida para cada pessoa
- Histórico de quem mudou o quê, com cancelamento e correção de lançamentos
- Relatórios, gráficos de consumo e exportação para Excel
- Chat da equipe e notificações push

## Tecnologias

| Camada | Tecnologia |
|---|---|
| Interface | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, Recharts |
| Servidor | Rotas de API do Next.js |
| Banco e login | Supabase (PostgreSQL e Auth) |
| IA | API do Claude, na leitura de notas fiscais |
| Código de barras | html5-qrcode e JsBarcode |
| Hospedagem | Vercel |

## Decisões técnicas

- **Permissão conferida em dois lugares.** O `proxy.ts` bloqueia a página, e cada rota de API confere a permissão de novo no banco antes de ler ou gravar.
- **Uma regra de compra só.** A conta fica em `app/lib/regraCompra.ts` e serve tanto a tela de Compras quanto o aviso do início, para os números nunca divergirem.
- **Validade nunca é escolhida sozinha.** Quando a pessoa pega um lote que vence depois de outro, o app avisa e pergunta, mas deixa continuar.

## Estrutura

```
app/
├── api/          rotas do servidor
├── components/   componentes compartilhados
├── lib/          regras de negócio, permissões e Supabase
└── ...           uma pasta por tela (estoque, balcao, compras, historico...)
supabase/
└── migrations/   mudanças do banco
proxy.ts          sessão e bloqueio de páginas
```

## Como rodar

Você precisa do Node.js 20.9 ou mais novo e de um projeto no Supabase. As migrações do repositório cobrem as mudanças feitas depois da criação do banco: as tabelas iniciais (como `produtos` e `estoque`) não estão nelas.

```bash
git clone https://github.com/Luizsilvah/meu-estoque.git
cd meu-estoque
npm install
npm run dev
```

Antes do `npm run dev`, crie um arquivo `.env.local` na raiz:

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
ANTHROPIC_API_KEY=
NEXT_PUBLIC_VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_CONTACT=
CRON_SECRET=
```

A `ANTHROPIC_API_KEY` só é usada na leitura de notas, e as chaves `VAPID` só nas notificações. O app abre em `http://localhost:3000`.

## Autor

**Luiz Henrique Silva Ramos Cerqueira**, estudante de Engenharia de Software na UNIFAN.
[LinkedIn](https://www.linkedin.com/in/luiz-henrique-0b9474281) · [GitHub](https://github.com/Luizsilvah)
