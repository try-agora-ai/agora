# ADR-0075: O Stryker testa mutações nas linhas alteradas do TypeScript

Status: proposta; emendada em 2026-11-05 por decisão do fundador (#883, seção "Exceção justificada no código"); sob a trava do CI, a rodada deixa um recibo que o `local-ci` pode aceitar (ADR-0108); desde o ADR-0114 (#1013), a mutação não roda no `local-ci` de cada pull request, e sim na noturna, arquivo por arquivo, sobre o que entrou na `development` desde a linha de base da mutação
Data: 2026-10-29
Origem: #594, épico #56

## Contexto

A revisão manual de mutações varia entre agentes. O spike da #594 matou 10 mutantes com Postgres/Valkey reais em 24,260 s. No diff do #589, 162 mutantes concluíram em menos de 9 min 56 s, com 31 sobreviventes e nenhum timeout; o dry run dos seis arquivos de teste alterados passou em 96 testes / 56 s. A seleção ampla de 803 testes excedeu dez minutos.

## Decisão

- `bun run test:mutation:changed` usa StrykerJS 10.1.1 com o runner do Vitest 5, por workspace, todos os operadores e sem cache. O diff parte do merge base com `origin/development`, incluindo staged, unstaged e untracked. Só entram linhas novas de fontes `.ts`/`.tsx` em `src`; testes, declarações, fontes geradas e o suporte de teste em `src/testing/` ficam fora. O teste continua selecionado quando mora nessa pasta. Emenda da #819: hooks de setup só têm efeito entre arquivos, e a seleção por arquivos alterados não os alcança; o que os guarda é o teste que prova o vazamento, `scripts/reset-after-file.test.mjs` (ADR-0088).
- O runner usa os arquivos de teste alterados no pacote; sem eles, usa todos os relacionados. O relatório declara essa seleção. A suíte normal continua no CI: esta seleção pode acusar mais sobreviventes, não provar que outro teste os mataria. `Killed` e `Timeout` de mutante contam como detecção, conforme o Stryker. `Survived` e `NoCoverage` falham; erro, prazo global excedido, mutante ignorado sem a marca aceita e dry run vazio também impedem sucesso. Mutante equivalente ou inalcançável precisa de análise, sem dispensa automática; confirmado, recebe a marca da seção "Exceção justificada no código".
- Usamos `forks` porque threads não respeitam a mudança de TZ dos testes. Links de workspace impedem o sandbox copiado; `inPlace`, com `disableTypeChecks: false`, só instrumenta as fontes selecionadas. O supervisor guarda essas fontes, encerra seu grupo de processos e restaura os bytes, inclusive em sinal ou timeout. Setup existente impede a execução. O orçamento é 600 s, com até quatro workers, limitados à metade dos núcleos. O comando entra no `verify` e no workflow equivalente; a revisão lê o relatório. Não edite fontes nem rode duas mutações simultaneamente no mesmo worktree.

## Exceção justificada no código

Decisão do fundador em 2026-11-05 (#883), ao ver a #799 bloqueada: `Ignored` era sempre erro, e um mutante equivalente ou inalcançável não tinha saída. O pull request ficava parado, ou o código piorava para agradar o teste.

- **A forma aceita é uma só:** `// Stryker disable next-line <mutator>: <motivo>`, sozinha na linha, logo acima do código, com um mutator nomeado e motivo não vazio. Várias marcas podem se empilhar sobre a mesma linha, uma por mutator.
- **O gate recusa, com saída 2:** `all`, lista de mutators, marca de arquivo ou de região, `restore`, comentário de bloco, marca no fim de uma linha de código e marca sem motivo, em qualquer linha de um arquivo com linha nova na mutação (diff só de remoção não entra); mutante `Ignored` sem marca exatamente acima, com o mesmo mutator e o mesmo motivo; e marca sem mutante na linha que ela nomeia.
- **A marca no diff é julgada no código dela.** A linha abaixo de uma marca alterada entra nos alvos da mutação, mesmo sem ter mudado: sem isso, ela não geraria mutante e a marca pareceria morta. A seleção de testes e o limite de 600 s não mudam.
- **A saída lista cada exceção,** uma linha por mutante: `mutation: exception <arquivo>:<linha> <mutator> <substituição>: <motivo>`. `docs/REVIEW.md`, item 8, manda conferir cada marca nova.

**Por que isso não afrouxa o gate para regra real.** `Survived`, `NoCoverage`, `RuntimeError`, `CompileError` e `Pending` reprovam como antes. Uma marca só alcança um mutator na linha onde o mutante começa, os outros mutators daquela linha continuam valendo, e cada mutante que ela esconde numa linha do diff aparece na saída, com o motivo, mesmo que a marca seja antiga. Regra real sem teste não é exceção, e a revisão bloqueia: o que falta nela é o teste.

**O que o gate não vê, e por isso é da revisão.** Se o motivo é verdadeiro, só a leitura diz. A marca vale para todos os mutantes daquele mutator na linha: em `a < b`, o `a <= b` pode ser equivalente e o `a >= b`, não; a saída mostra a substituição de cada um para isso ser conferido. Uma marca antiga, sem mudança no diff, cobre a linha abaixo dela quando essa linha é reescrita, inclusive para outra regra, com o motivo antigo e saída 0: por isso a revisão lê toda linha `mutation: exception`, não só as de marca nova. Um mutante de várias linhas (`BlockStatement` no corpo de uma função) é listado só pela linha inicial, embora cubra o corpo; os mutantes internos seguem julgados. Código apagado abaixo de uma marca que não mudou pode deixá-la morta sem que o diff a alcance. Uma marca alterada acima de código sem mudança, cujo mutante ocupa várias linhas (o corpo de uma função), é recusada como morta, porque o Stryker só gera o mutante cuja extensão inteira está nos alvos, e só a linha de cima entra: o gate falha fechado, e o autor altera o corpo no mesmo diff.

**Alternativas rejeitadas.** Aceitar todo `Ignored` que traga `statusReason`: o relatório não distingue a forma, `all` e a marca de arquivo trazem motivo, e a marca sem motivo traz o texto padrão `Ignored using a comment`. `mutator.excludedMutations` e plugin de ignorer: desligam um padrão inteiro, no repositório todo, longe do mutante. Lista de exceções fora do código: fica longe da linha e envelhece sem ninguém ver. Manter a recusa total: é o que parava os pull requests.

## Alternativas rejeitadas

Mutação manual custa duas execuções humanas e não é reproduzível. Suite relacionada ampla ou menos operadores não couberam no orçamento; selecionar testes preserva todos os operadores. Runner command perde a seleção por cobertura de cada teste. Cache incremental foi adiado para não reutilizar prova antiga.

## Consequências

O gate pode recusar testes de outros arquivos que não foram selecionados; mutante equivalente só passa com a marca, e a revisão a confere. Exceder o prazo global falha, sem declarar a mudança protegida. Rust e scripts JavaScript ficam fora. Não muda a arquitetura de execução do produto nem o modelo LikeC4.

## Como é conferido

`scripts/mutation-changed.test.mjs`: diff Git real e CLI com Stryker/Vitest reais, regra coberta, sem cobertura, dry run vazio, prazo, SIGTERM com restauração, a marca aceita e cada recusa. A prova contra Postgres/Valkey e a medida do #589 estão no comentário do spike da #594.

## Quando rever

Ao atualizar Stryker/Vitest, quando um PR típico exceder dez minutos ou quando falsos positivos por seleção impedirem o uso.

## Em linguagem simples

Um programa estraga temporariamente as linhas novas e exige que os testes percebam. Ele mostra as falhas que passaram despercebidas, restaura os arquivos e bloqueia a entrega quando não consegue concluir a prova. Quando um estrago não muda nada de verdade, a pessoa escreve o motivo numa marca logo acima da linha, e o revisor confere a marca.
