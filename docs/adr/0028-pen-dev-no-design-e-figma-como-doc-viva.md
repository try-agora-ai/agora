# ADR-0028: Telas novas são desenhadas e revisadas no pen.dev, e o Figma vira a documentação viva do que está em produção

Status: substituída por ADR-0065
Data: 2026-10-15
Origem: #130 (pesquisa em `docs/research/pen-dev.md`) e decisão do fundador de 2026-10-15, registrada no #152
Substitui: ADR-0022, só o item "o Figma é a fonte do design"; ADR-0023, só a exigência do link do node e das screenshots do Figma no pull request de cada componente e a conferência contra esse node (o resto do ADR-0022 continua valendo, e do ADR-0023 continuam o Code Connect suspenso e a ligação pelo nome)

## Contexto

O ADR-0022 fez do Figma a fonte do design, com revisão por comentário no próprio arquivo. A cota do MCP da Figma no plano Pro (200 chamadas por dia, compartilhadas entre os agentes) parou o design da #121 no meio da revisão. A pesquisa da #130 mostrou que o CLI do pen.dev desenha, exporta PNG e grava `.pen` (JSON) sem interface e sem essa cota. As telas da #123, da #138 e da #121 já foram feitas assim. Decisão do fundador, em 2026-10-15: "podemos usar o pen dev no lugar do figma, e o figma vira só pra o que tá em produção e validado, meio que como doc viva".

## Decisão

- Tela e componente novos são desenhados no pen.dev, pelo editor sem interface (`pen interactive -o`), nunca pelo MCP do app desktop. A tela usa só instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`; componente novo entra em `build-lib.mjs`, e a biblioteca é gerada pelo script, nunca editada à mão.
- O `.pen`, o script que o gera e o PNG de cada estado vão no pull request da issue de design. A revisão do fundador é feita no GitHub, nesse pull request.
- O `.pen` aprovado no repositório é a fonte do design. O código segue o `.pen`, e a ligação continua pelo nome (ADR-0023).
- O pull request de cada componente traz o caminho do `.pen` e do PNG aprovados, o nome do componente na biblioteca do pen.dev (`metadata.component` em `build-lib.mjs`) e a captura do app ao lado do PNG. É essa a prova da ligação pelo nome, no lugar do link do node e das screenshots do Figma que o ADR-0023 pedia, que só existem depois da sincronização.
- O Figma deixa de ser fonte e passa a ser a documentação viva do que está em produção e foi validado no staging. Nenhuma implementação lê o Figma para decidir o que construir.
- A sincronização com o Figma é um passo próprio do fluxo de `docs/DESIGN.md`: depois que o fundador valida a tela no staging, um agente sobe a tela para `40 / Screens` e o componente novo para `30 / Components` pelo MCP da Figma, na cota (de 3 a 6 chamadas por tela, nunca mais de um lote por dia).

## Alternativas rejeitadas

- **Manter o Figma como fonte e revisar lá (ADR-0022 inteiro):** a cota e os cliques param o design no meio da revisão, como na #121.
- **pen.dev só como rascunho, com revisão no Figma:** soma a cota e o script de comentários ao custo de traduzir cada `.pen` para o Figma antes da revisão.
- **Abandonar o Figma:** perde o lugar em que o fundador e quem não lê o repositório veem o produto como ele está, com os componentes navegáveis.
- **Sincronizar o Figma a cada tela aprovada, antes do staging:** gasta a cota com telas que ainda mudam na implementação; o Figma passaria a mostrar o que não existe.

## Consequências

O design deixa de depender da cota da Figma e entra no diff, onde todo agente lê e responde sem credencial pessoal. A revisão perde o comentário ancorado num ponto da tela: o fundador comenta no PNG ou no `.pen` do pull request. O plano Free do pen.dev limita a 5 dias de design por agente por mês e a um agente por vez. O Figma fica atrás do produto até a sincronização, e o script de comentários (`scripts/figma-comments.mjs`) passa a servir só a comentários sobre essa documentação. Fica proibido desenhar tela nova direto no Figma e implementar a partir dele.

## Como é conferido

`node design/spike-pen/check-pen.mjs <arquivos .pen>` confere que a tela só usa componentes e variantes da biblioteca e variáveis `$agora:`; `scripts/check-pen.test.mjs`, no `bun run verify`, confere o check. Os valores dos tokens são escritos em `build-lib.mjs`, e o `bun run check:tokens` (`scripts/check-tokens.mjs`, com teste), no `bun run verify`, acusa qualquer diferença entre as variáveis do `agora.lib.pen` e o `apps/web/src/index.css` (#87). O check não roda sobre `design/` no CI: rodá-lo é passo da issue de design, com a saída em `logs/check.txt`. Regra visual (quebra de texto, sobreposição, alinhamento) e a sincronização com o Figma são só revisão. No pull request de cada componente, o revisor confere nome do arquivo, do componente e das props contra o nome na biblioteca do pen.dev e a captura do app contra o PNG; também só revisão.

## Quando rever

Quando o limite do plano Free travar o trabalho de design numa semana, quando uma versão do formato `.pen` quebrar o gerador ou o check, ou quando a sincronização com o Figma não couber na cota diária.

## Em linguagem simples

As telas novas passam a ser desenhadas por agentes numa ferramenta chamada pen.dev, e o fundador as revisa pelas imagens que aparecem no pull request do GitHub. O Figma continua existindo, mas como um retrato atualizado do que já está no ar e foi conferido: um agente o atualiza depois que a tela é aprovada no ambiente de testes. Isso tira o design do limite diário de uso do Figma; o custo é o limite de dias do plano gratuito do pen.dev e perder o comentário marcado num ponto da tela.
