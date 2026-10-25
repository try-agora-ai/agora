# ADR-0067: A resposta do agent é lida como Markdown numa árvore mdast e a web a renderiza nó a nó, sem HTML, com as citações lidas na mesma árvore

Status: proposta
Data: 2026-10-23
Origem: #314

## Contexto

Os modelos respondem em Markdown (títulos, listas, negrito, links, tabelas), e o balão do agent mostrava esse texto cru, com `**`, `#` e `|` à vista. A #314 pede a resposta formatada, sem HTML cru, com links só `http`/`https` abrindo fora, e as marcas `:cite[n]` (ADR-0048) tratadas dentro do parser, não por troca de texto. A revisão do #336 mostrou, em três rodadas, que ler a marca no parser não fecha: a issue foi corrigida para a regra estrutural abaixo, de token antes do parser e citação lida na árvore. A Dust faz o mesmo com `react-markdown` e uma diretiva do `remark-directive` para `:cite[…]`.

## Decisão

- A web lê o texto da mensagem de agent com `mdast-util-from-markdown` e as extensões GFM (`micromark-extension-gfm` e `mdast-util-gfm`), e o componente `MessageMarkdown` (`apps/web/src/components/agora/message-markdown.tsx`) transforma cada nó da árvore num elemento React. Nada passa por `dangerouslySetInnerHTML`.
- HTML cru (`html` na árvore) aparece como o texto que é. Imagem aparece como a descrição (`alt`): imagens estão fora do escopo da #314, e carregar um endereço que o modelo escreveu entregaria a leitura da Room a um terceiro.
- Um link só vira `<a>` se o endereço for `http:` ou `https:`, e abre noutra aba sem `opener` nem `Referer`, como as citações. `javascript:`, `data:` e endereço sem esquema mostram só o texto.
- **Antes do parser, cada marca vira um token.** O `piecesOf` acha as marcas `:cite[n]` (`:cite[1,2]`, com espaços opcionais em volta das vírgulas, numa linha só, a forma que o post escreve), e cada uma é trocada por `:`, o caractere de uso privado U+E000, o índice da marca na resposta e U+E001. O Markdown lê o token como texto comum: nenhum caractere dele tem sentido para o CommonMark ou o GFM, e o `:` do começo é o da marca, então o texto em volta (ênfase com `_`, por exemplo) é lido como era com a marca. Antes da troca saem do texto do modelo todos os U+E000 e U+E001, também escritos como referência numérica (`&#57344;`, `&#xE001;`), que o parser decodificaria; a remoção se repete até o texto não mudar, para uma referência partida pelo próprio caractere não se recompor. Assim o modelo não escreve um token, e o parser nunca vê o `[n]` de uma marca: nem como texto de link (`:cite[1](https://…)`), nem como rótulo de uma definição (`[1]: https://…`), nem como fim de um endereço solto (`https://…/:cite[1]`).
- **A marca escapada `\:cite[n]` é citação.** O post a lê como marca (ADR-0048) e a conta entre as fontes do run, então a tela mostra a mesma citação, e a barra do escape some com ela. Depois de uma barra escapada (`\\:cite[n]`), aparece a barra e a marca continua citação.
- **Depois do parser, um token num nó de texto vira a citação da fonte n do run.** Um token de número que a resposta não cita aparece como o texto original `:cite[n]`, nunca como link. Em código (em linha ou em bloco) e em HTML cru, o token volta exatamente a como o modelo escreveu a marca, com o escape se houver: uma marca dentro de código continua código.
- **Um link com um token em qualquer lugar não é link.** Se o endereço, o título, o texto do link ou uma imagem dentro dele (endereço, título ou descrição) tiverem um token, o link perde o endereço e aparece como o seu texto, com a citação renderizada normalmente. O token que estava só no endereço ou no título aparece como citação depois do texto, para nenhuma citação sumir com o endereço. A imagem faz o mesmo: a descrição, com as citações, e depois as do endereço e do título. Assim nenhum `href` do modelo tem algo vindo de dentro de uma marca, e nenhuma citação fica dentro de um link do modelo.
- Definições de referência (`[1]: https://…`) não são lidas: a construção `definition` do micromark fica desligada, e a definição aparece como o texto que o modelo escreveu; também `[texto][rótulo]` fica como texto. Com os tokens, uma definição já não alcança uma citação; ler links por rótulo continua fora do escopo, e os modelos escrevem links em linha.
- Uma marca partida por quebra de linha ou tabulação, que o post não escreve nem lê, fica como texto.
- Item de lista "frouxa" (com linha em branco entre os itens) separa os parágrafos por margem e continua `display: list-item`: um item `flex` não desenha o número nem o marcador.
- Uma quebra de linha simples continua quebrando a linha (`whitespace-pre-line`), como o balão fazia antes; o CommonMark a trataria como espaço.
- Tabela larga rola dentro do balão, que mantém a largura máxima (#111).
- A mensagem de pessoa não muda: texto com as menções, sem Markdown.

## Alternativas rejeitadas

- **`react-markdown` com `remark-gfm` e `remark-directive`, como a Dust:** traz o `unified`, o `remark-rehype`, o `mdast-util-to-hast` e o `hast-util-to-jsx-runtime`, cerca de vinte pacotes novos no lockfile, para fazer a mesma tradução que o `MessageMarkdown` faz em um arquivo. A diretiva seria mais um parser para uma marca que o `piecesOf` já lê.
- **`marked` ou `markdown-it` com um sanitizador:** produzem HTML em texto, que precisaria do `dangerouslySetInnerHTML` e de um sanitizador como o DOMPurify. A segurança passaria a depender da configuração do sanitizador, em vez de o HTML simplesmente não existir.
- **`markdown-to-jsx` (9.10.3, MIT):** o menor, por pouco: 78 KB minificado e 28 KB com gzip, contra 114 KB e 31 KB do parser escolhido, medidos com `bun build --minify` em 2026-10-23. É um pacote novo, transforma HTML cru em elementos por padrão (precisa de opção para não fazê-lo) e segue o CommonMark com menos rigor. Os três pacotes escolhidos já estavam no lockfile, auditados e usados pelo `scripts/check-pr-body.mjs`.
- **Ler a marca dentro do parser** (uma construção do micromark, como a `CITATION_MARKS` das rodadas 1 a 3, ou uma diretiva do `remark-directive`, como a Dust): o parser continua vendo o `[n]` da marca, e cada forma do Markdown que o alcança precisa do seu remendo. A revisão do #336 achou, depois de fechadas a definição, o link logo depois, o rótulo, o autolink e a imagem, mais três: a marca escapada, a marca na descrição de uma imagem dentro de um link e a marca no fim de um endereço solto.
- **Trocar a marca por um texto comum antes do parser** (um número entre colchetes, um caractere visível): o modelo poderia escrevê-lo, e uma marca dentro de código viraria citação. O token de uso privado não pode ser escrito, e em código volta a ser a marca.

## Consequências

- O pacote da web cresce com o parser em 115,9 KB (32,6 KB com gzip): o `index-*.js` do `vite build` (`bun run --filter @agora/web build`) tem 1.114,87 KB (307,17 KB com gzip) com o `message-bubble.tsx` da base (`07d5097`) e 1.230,76 KB (339,81 KB com gzip) com o deste ADR (com os tokens das citações), medido em 2026-10-23 no mesmo worktree, trocando só esse arquivo.
- Um nó que o `MessageMarkdown` não conhece (de uma extensão futura) não aparece; quem acrescentar uma extensão acrescenta o nó.
- Notas de rodapé do GFM aparecem como o texto `[^n]`, sem link.

## Como é conferido

`apps/web/src/components/agora/message-markdown.test.tsx` (formatação, `<script>` e `<img onerror>` como texto, link `javascript:`, citação em lista e em tabela, definição de referência que não toma o lugar da citação em parágrafo, lista, tabela e citação em bloco; link, link por rótulo, autolink e imagem logo depois de `:cite[n]` nessas quatro estruturas; e uma tabela que cruza quinze formas das três rodadas da revisão (entre elas a marca escapada, a marca na descrição de uma imagem dentro de um link, no fim de um endereço solto, no endereço e no título de um link, e os caracteres de uso privado escritos pelo modelo, também como referência) com parágrafo, lista, tabela e citação em bloco, com um número citado e um não citado, conferindo que a citação é a fonte do run, que nenhuma fica dentro de um link do modelo e que nenhum `href` tem algo de dentro de uma marca; marca em código, escapada ou não; marca partida por quebra de linha ou tabulação; link em volta de uma marca; mensagem de pessoa, tabela larga) e as jornadas "an agent's reply written in Markdown reads formatted in the Room" e "an agent's list with blank lines between its items keeps its numbers and bullets" (estilo calculado no Chromium) em `e2e/room-viva.spec.ts`. O `bun run check:deps` recusa um parser novo na web sem uma linha em `scripts/check-deps.mjs`.

## Quando rever

O produto pedir imagens, Markdown na mensagem de pessoa ou edição de mensagem; ou uma marca nova além de `:cite`, que entra pelo mesmo token. Uma forma nova de link no parser (uma extensão) passa pela mesma regra: link com token não é link.

## Em linguagem simples

A resposta do agent agora aparece formatada, com títulos, listas, negrito, links e tabelas. O texto é lido como uma árvore e cada parte vira um pedaço da tela; nenhum trecho vira código da página, então um `<script>` escrito na resposta aparece como texto e não roda. Os números das fontes continuam no lugar, inclusive dentro de listas e tabelas.
