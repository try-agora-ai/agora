# ADR-0054: A resposta do agent é lida como Markdown numa árvore mdast e a web a renderiza nó a nó, sem HTML, com as citações lidas na mesma árvore

Status: proposta
Data: 2026-10-23
Origem: #314

## Contexto

Os modelos respondem em Markdown (títulos, listas, negrito, links, tabelas), e o balão do agent mostrava esse texto cru, com `**`, `#` e `|` à vista. A #314 pede a resposta formatada, sem HTML cru, com links só `http`/`https` abrindo fora, e as marcas `:cite[n]` (ADR-0048) tratadas dentro do parser, não por troca de texto. A Dust faz o mesmo com `react-markdown` e uma diretiva do `remark-directive` para `:cite[…]`.

## Decisão

- A web lê o texto da mensagem de agent com `mdast-util-from-markdown` e as extensões GFM (`micromark-extension-gfm` e `mdast-util-gfm`), e o componente `MessageMarkdown` (`apps/web/src/components/agora/message-markdown.tsx`) transforma cada nó da árvore num elemento React. Nada passa por `dangerouslySetInnerHTML`.
- HTML cru (`html` na árvore) aparece como o texto que é. Imagem aparece como a descrição (`alt`): imagens estão fora do escopo da #314, e carregar um endereço que o modelo escreveu entregaria a leitura da Room a um terceiro.
- Um link só vira `<a>` se o endereço for `http:` ou `https:`, e abre noutra aba sem `opener` nem `Referer`, como as citações. `javascript:`, `data:` e endereço sem esquema mostram só o texto.
- As marcas `:cite[n]` são procuradas nos nós de texto da árvore, com o mesmo `piecesOf` de antes: uma marca dentro de código continua código, e uma de número que a resposta não cita fica como está escrita.
- A marca `:cite[n]` (`:cite[1,2]`, com espaços opcionais em volta das vírgulas, numa linha só, a forma que o post escreve) é lida pelo micromark como um pedaço só de texto, por uma construção nossa de poucas linhas (`CITATION_MARKS`). Sem ela, o `[1]` da marca seria o texto de um link que o modelo escrevesse logo depois (`:cite[1](https://…)`), e o "1" levaria ao endereço do modelo, sem ícone nem trecho da fonte. Com ela, a citação é a fonte n do run e o que vem depois é lido como qualquer texto da resposta: `(https://…)` aparece como foi escrito, e o endereço solto vira link para ele mesmo, como em qualquer parte da resposta (autolink do GFM). O `piecesOf` da web aceita a mesma forma; uma marca partida por quebra de linha ou tabulação, que o post não escreve, fica como texto.
- Um link que o modelo escreve em volta de uma marca (`[texto :cite[1]](https://…)`) não vira link: o texto aparece, com a citação, e o endereço não, como num link `javascript:`. Senão a citação ficaria dentro do link do modelo.
- Definições de referência (`[1]: https://…`) não são lidas: a construção `definition` do micromark fica desligada, e a definição aparece como o texto que o modelo escreveu. Lida, uma definição de rótulo numérico transformaria o `[1]` de `:cite[1]` num link para o endereço dela, no lugar da fonte do run. Por isso também `[texto][rótulo]` fica como texto; os modelos escrevem links em linha.
- Item de lista "frouxa" (com linha em branco entre os itens) separa os parágrafos por margem e continua `display: list-item`: um item `flex` não desenha o número nem o marcador.
- Uma quebra de linha simples continua quebrando a linha (`whitespace-pre-line`), como o balão fazia antes; o CommonMark a trataria como espaço.
- Tabela larga rola dentro do balão, que mantém a largura máxima (#111).
- A mensagem de pessoa não muda: texto com as menções, sem Markdown.

## Alternativas rejeitadas

- **`react-markdown` com `remark-gfm` e `remark-directive`, como a Dust:** traz o `unified`, o `remark-rehype`, o `mdast-util-to-hast` e o `hast-util-to-jsx-runtime`, cerca de vinte pacotes novos no lockfile, para fazer a mesma tradução que o `MessageMarkdown` faz em um arquivo. A diretiva seria mais um parser para uma marca que o `piecesOf` já lê.
- **`marked` ou `markdown-it` com um sanitizador:** produzem HTML em texto, que precisaria do `dangerouslySetInnerHTML` e de um sanitizador como o DOMPurify. A segurança passaria a depender da configuração do sanitizador, em vez de o HTML simplesmente não existir.
- **`markdown-to-jsx` (9.10.3, MIT):** o menor, por pouco: 78 KB minificado e 28 KB com gzip, contra 114 KB e 31 KB do parser escolhido, medidos com `bun build --minify` em 2026-10-23. É um pacote novo, transforma HTML cru em elementos por padrão (precisa de opção para não fazê-lo) e segue o CommonMark com menos rigor. Os três pacotes escolhidos já estavam no lockfile, auditados e usados pelo `scripts/check-pr-body.mjs`.
- **Trocar `:cite[n]` por um marcador no texto antes do parser:** é a troca de texto que a #314 recusa; uma marca dentro de código viraria citação.

## Consequências

- O pacote da web cresce com o parser em 114,7 KB (32,2 KB com gzip): o `index-*.js` do `vite build` (`bun run --filter @agora/web build`) tem 1.114,87 KB (307,17 KB com gzip) com o `message-bubble.tsx` da base (`07d5097`) e 1.229,61 KB (339,32 KB com gzip) com o deste ADR, medido em 2026-10-23 no mesmo worktree, trocando só esse arquivo.
- Um nó que o `MessageMarkdown` não conhece (de uma extensão futura) não aparece; quem acrescentar uma extensão acrescenta o nó.
- Notas de rodapé do GFM aparecem como o texto `[^n]`, sem link.

## Como é conferido

`apps/web/src/components/agora/message-markdown.test.tsx` (formatação, `<script>` e `<img onerror>` como texto, link `javascript:`, citação em lista e em tabela, definição de referência que não toma o lugar da citação em parágrafo, lista, tabela e citação em bloco; link, link por rótulo, autolink e imagem logo depois de `:cite[n]` nessas quatro estruturas; marca partida por quebra de linha ou tabulação; link em volta de uma marca; mensagem de pessoa, tabela larga) e as jornadas "an agent's reply written in Markdown reads formatted in the Room" e "an agent's list with blank lines between its items keeps its numbers and bullets" (estilo calculado no Chromium) em `e2e/room-viva.spec.ts`. O `bun run check:deps` recusa um parser novo na web sem uma linha em `scripts/check-deps.mjs`.

## Quando rever

O produto pedir imagens, Markdown na mensagem de pessoa ou edição de mensagem; ou uma marca nova além de `:cite`, que justifique uma diretiva no parser.

## Em linguagem simples

A resposta do agent agora aparece formatada, com títulos, listas, negrito, links e tabelas. O texto é lido como uma árvore e cada parte vira um pedaço da tela; nenhum trecho vira código da página, então um `<script>` escrito na resposta aparece como texto e não roda. Os números das fontes continuam no lugar, inclusive dentro de listas e tabelas.
