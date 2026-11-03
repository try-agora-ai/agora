# ADR-0075: O Stryker testa mutações nas linhas alteradas do TypeScript

Status: proposta
Data: 2026-10-29
Origem: #594, épico #56

## Contexto

A revisão manual de mutações varia entre agentes. O spike da #594 matou 10 mutantes com Postgres/Valkey reais em 24,260 s. No diff do #589, 162 mutantes concluíram em menos de 9 min 56 s, com 31 sobreviventes e nenhum timeout; o dry run dos seis arquivos de teste alterados passou em 96 testes / 56 s. A seleção ampla de 803 testes excedeu dez minutos.

## Decisão

- `bun run test:mutation:changed` usa StrykerJS 10.1.1 com o runner do Vitest 5, por workspace, todos os operadores e sem cache. O diff parte do merge base com `origin/development`, incluindo staged, unstaged e untracked. Só entram linhas novas de fontes `.ts`/`.tsx` em `src`; testes, declarações, fontes geradas e o suporte de teste em `src/testing/` ficam fora. O teste continua selecionado quando mora nessa pasta. Emenda da #819: hooks de setup só têm efeito entre arquivos, e a seleção por arquivos alterados não os alcança; o que os guarda é o teste que prova o vazamento, `scripts/reset-after-file.test.mjs` (ADR-0088).
- O runner usa os arquivos de teste alterados no pacote; sem eles, usa todos os relacionados. O relatório declara essa seleção. A suíte normal continua no CI: esta seleção pode acusar mais sobreviventes, não provar que outro teste os mataria. `Killed` e `Timeout` de mutante contam como detecção, conforme o Stryker. `Survived` e `NoCoverage` falham; erro, prazo global excedido, mutante ignorado e dry run vazio também impedem sucesso. Mutante equivalente precisa de análise, sem dispensa automática.
- Usamos `forks` porque threads não respeitam a mudança de TZ dos testes. Links de workspace impedem o sandbox copiado; `inPlace`, com `disableTypeChecks: false`, só instrumenta as fontes selecionadas. O supervisor guarda essas fontes, encerra seu grupo de processos e restaura os bytes, inclusive em sinal ou timeout. Setup existente impede a execução. O orçamento é 600 s, com até quatro workers, limitados à metade dos núcleos. O comando entra no `verify` e no workflow equivalente; a revisão lê o relatório. Não edite fontes nem rode duas mutações simultaneamente no mesmo worktree.

## Alternativas rejeitadas

Mutação manual custa duas execuções humanas e não é reproduzível. Suite relacionada ampla ou menos operadores não couberam no orçamento; selecionar testes preserva todos os operadores. Runner command perde a seleção por cobertura de cada teste. Cache incremental foi adiado para não reutilizar prova antiga.

## Consequências

O gate pode recusar mutantes equivalentes e testes de outros arquivos que não foram selecionados. Exceder o prazo global falha, sem declarar a mudança protegida. Rust e scripts JavaScript ficam fora. Não muda a arquitetura de execução do produto nem o modelo LikeC4.

## Como é conferido

`scripts/mutation-changed.test.mjs`: diff Git real e CLI com Stryker/Vitest reais, regra coberta, sem cobertura, dry run vazio, prazo e SIGTERM com restauração. A prova contra Postgres/Valkey e a medida do #589 estão no comentário do spike da #594.

## Quando rever

Ao atualizar Stryker/Vitest, quando um PR típico exceder dez minutos ou quando falsos positivos por seleção impedirem o uso.

## Em linguagem simples

Um programa estraga temporariamente as linhas novas e exige que os testes percebam. Ele mostra as falhas que passaram despercebidas, restaura os arquivos e bloqueia a entrega quando não consegue concluir a prova.
