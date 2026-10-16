# #170 · Entrada e primeiro acesso com a marca

Telas da [issue #170](https://github.com/try-agora-ai/agora/issues/170), desenhadas no pen.dev como as da #123: arquivos `.pen` feitos pelo CLI sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

| Arquivo | Telas |
| --- | --- |
| `sign-in.pen` | Entrada: padrão, vinda de um convite, erro do provedor, email inválido, enviando, "Check your email", link vencido; padrão e "Check your email" em 390 |
| `first-access.pen` | Primeiro acesso: criar o workspace (padrão, nome inválido, criando, e em 390) e aceitar o convite (padrão, entrando, vencido) |

Os PNG do desenho ficam em `png/<tela>.png` (escala 1, como o editor exporta), os dos componentes novos em `png/components/`, e as capturas do app rodando de verdade em `app/<tela>.png`, com o mesmo nome do PNG do desenho (reduzidas a 256 cores para pesar menos no repositório). As capturas de "Sending link" e do convite vencido, feitas na revisão, entraram no commit `4f262aa` e saíram no seguinte; o pull request as mostra por esse commit.

## O que veio do Figma

Arquivo [Branding](https://www.figma.com/design/TH3kCy5BjnK2YdBaEINRW1/Branding), página `ID visual`, lido em 2026-10-16 com 5 chamadas ao MCP da Figma (`get_metadata` do arquivo e da página, e `get_design_context` com screenshot de três nós). Pelo ADR-0028, o Figma foi a referência do que já existe; o desenho novo é o deste diretório.

| Nó | O que é | Como entrou |
| --- | --- | --- |
| `17:40` 01 / Fundamentos da marca | Cores: fundo mineral `#202522`, texto marfim `#F3EEE4`, pedra `#DCDAD2`, tinta `#252B28`, cinza mineral `#747B75`, ação e agentes `#245CFF`. Tipografia: Instrument Serif no logotipo e nos títulos, DM Sans no texto e na interface | As cores já são tokens do app (`sidebar`, `sidebar-foreground`, `secondary`, `foreground`, `primary`); nenhuma cor nova. O cinza mineral não foi usado. Instrument Serif nos títulos das páginas de entrada, pela variável nova `font/serif` |
| `17:42` Componentes aprovados | `Agora / Logotipo` (Cor=Marfim, Tinta): a escrita "Agora" em Instrument Serif 38, sem acento; o botão azul "Join the waitlist" | `Brand / Wordmark` (Color=Ivory, Ink). O botão é de marketing: a entrada usa o `Controls / Button` da biblioteca, já no mesmo azul |
| `58:44` Agora / Cena 01 / Hero | A paisagem pintada aprovada, com o logotipo em marfim por cima | `Brand / Scene` (Layout=Side, Top). A imagem é `apps/web/src/assets/brand/agora-landscape.webp` (1774 × 887, convertida do PNG que o MCP entregou), servida pela própria origem: a CSP só aceita imagem dela |

Ficaram de fora, por serem do site de marketing (fora do escopo da issue): navegação do site, "A NEW SPACE FOR WORK", a tag do agente e o cartão de entrega de um agente. O logotipo vetorial (`99:321`) não entrou: o wordmark continua como texto na fonte que o app já carrega do próprio pacote (`@fontsource/instrument-serif`).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                # a biblioteca, se mudou
$ node design/170-sign-in-brand/build.mjs            # as telas, os PNG e os componentes
$ node design/170-sign-in-brand/build.mjs sign-in    # um arquivo só
$ node design/spike-pen/check-pen.mjs design/170-sign-in-brand/*.pen
```

A saída de cada sessão do editor fica em `logs/<arquivo>.txt` e a do check em `logs/check.txt`.

## Componentes novos (proposta)

Entraram em `build-lib.mjs`, na área nova `Brand` (em `docs/DESIGN.md` e no check):

- `Brand / Wordmark`, Color=Ivory|Ink: o logotipo tipográfico.
- `Brand / Scene`, Layout=Side|Top: Side é a metade esquerda da página larga, com o wordmark em cima e a frase da marca embaixo; Top é a faixa acima do formulário na tela estreita, só com o wordmark. Uma sombra de `color/sidebar` com opacidade 0,35 mantém o texto marfim legível sobre a pintura.

O check de `.pen` passou a aceitar preenchimento de imagem (`fill: { type: "image" }`): é um arquivo do repositório, não uma cor fora dos tokens. Uma cor literal ao lado da imagem continua acusada (`scripts/check-pen.test.mjs`).

## No código

| Biblioteca | Código |
| --- | --- |
| `Brand / Wordmark` | `apps/web/src/components/agora/wordmark.tsx`, `Wordmark`, prop `color` |
| `Brand / Scene` | `apps/web/src/components/agora/scene.tsx`, `Scene`. Layout=Top abaixo de 768 px e Side a partir daí, pelo CSS: um elemento só, para a página ter um único título de nível 1 |
| A página (cena e coluna de 384) | `apps/web/src/components/agora/auth-page.tsx`, `AuthPage` e `AuthHeader` |

## Limites conhecidos

- A General não abre sozinha depois do primeiro acesso: o app mostra "Choose a Room" com a General na lista (#108, #115). A captura `app/work-after-joining.png` mostra isso. Abrir a General direto é decisão de produto, perguntada no pull request.
- Na captura da entrada em desenvolvimento aparece "Sign in as…" (#133), que não existe em produção nem no desenho.
- Tipografia e larguras são literais, como no resto da biblioteca (o check não as cobre).
