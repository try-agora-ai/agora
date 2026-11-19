# ADR-0114: A mutação sai do CI de cada pull request e roda só na noturna

Status: proposta; emendada pelo #1086 (a mutação roda num workflow diário do Actions)
Data: 2026-11-07
Origem: #1013 (decisão do fundador de 2026-11-07). Emenda o ADR-0075 (onde a mutação roda) e o ADR-0108 (o recibo deixa de ser lido).

## Contexto

O `local-ci` rodava `test:mutation:changed` em todo pull request (ADR-0075). O recibo do autor (ADR-0108) só evitava medir duas vezes o mesmo commit; a mutação continuava sendo o passo mais longo de cada publicação, de 5 a 10 minutos, sozinha, numa fila serializada. Com três autores, essa fila virou o gargalo das entregas. O fundador decidiu, em 2026-11-07, tirar a mutação do CI por pull request e rodá-la só de noite, para acelerar as entregas.

## Decisão

- **Por pull request.** O plano do `local-ci` (`scripts/ci-plan.mjs`) não tem passo de mutação, qualquer que seja o diff, e o `local-ci` não lê recibo. O `check:pr` não pede a medição ao autor. O status `local-ci` continua obrigatório para o merge, com todos os outros passos, sem nenhuma outra mudança.
- **Na noturna.** O `fullPlan` da noturna ganha o passo `mutation`, sozinho, depois dos testes e antes do build: `scripts/mutation-nightly.mjs <desde>` muta as linhas TypeScript que entraram na `development` desde a linha de base da mutação. Cada arquivo roda sozinho, com `test:mutation:changed --base <desde> --only <arquivo>`, com até os 600 s do ADR-0075, agora por arquivo; a seleção de testes, os operadores e as regras de exceção do ADR-0075 não mudam.
- **A linha de base.** Fica em `~/.local/state/agora/ci/mutation-baseline`: o commit de partida e os arquivos já provados limpos depois dele, com o commit em que foram provados. Ela não depende da noturna inteira verde, nem do histórico, nem da `main`. Sem o arquivo, a primeira noturna da `development` o cria no próprio commit e não muta nada (o merge deste PR é, na prática, o ponto de partida); `node scripts/mutation-nightly.mjs --seed [ref]` o fixa à mão. Só um relatório limpo (sem sobrevivente nem arquivo sem prova) a avança para o commit da noite. Num relatório vermelho, ela fica, e os arquivos que passaram ficam anotados: na noite seguinte não rodam de novo, salvo se mudaram, e o teto vai para o resto. Uma tentativa com `AGORA_CI_NIGHTLY_REF` muta a partir do próprio commit (nada) e não lê nem move a linha de base.
- **O teto.** O passo inteiro tem um teto, de 90 minutos por padrão (`AGORA_MUTATION_NIGHTLY_MINUTES`), e cada arquivo recebe no máximo o tempo que resta. Os arquivos que o teto corta entram na issue como "sem prova" e ficam para a noite seguinte. Assim a noturna não segura a trava do CI, que é a mesma do `ci:local` e do `publish:pr`, por horas.
- **O resultado.** `Survived` e `NoCoverage` viram, cada um, uma linha da issue `Mutantes sobreviventes na development`, com arquivo, linha, mutator, resultado e o PR que trouxe a linha (o `git blame` da linha e o primeiro commit da linha principal da `development` que a contém: o merge `Merge pull request #N` ou o commit terminado em `(#N)`). Um arquivo cuja rodada errou, estourou o prazo ou recusou uma exceção entra na mesma issue como "sem prova". A issue é aberta ou recebe um comentário pelo mesmo `openOrUpdateIssue` da noturna, e a noturna que muta limpo a fecha. Qualquer um desses casos deixa o passo, e a noturna, vermelhos; a promoção para a `main` continua exigindo `nightly` verde no commit exato (ADR-0087). Uma noturna vermelha só pela mutação, com relatório, não abre a `Rodada noturna vermelha na development`, que faz o `publish:pr` avisar `BASE_RED` a todo autor; se o passo falhar sem relatório, ela abre.
- **GitHub depois do status.** O status `nightly` é escrito antes de qualquer chamada às issues, e uma falha do `gh` nas issues fica no log sem mudar o resultado da noite.
- **O recibo.** A mutação rodada sob a trava continua gravando o recibo do ADR-0108, e a guarda continua recusando um recibo escrito à mão (#973). Nada mais o lê; ficam para não mexer na guarda nesta entrega.

## Emenda (#1086): a mutação roda numa agenda diária no Actions

Data: 2026-11-18. O `nightly` passou a vir de cada push na `development` (ADR-0087, emenda do #1086), e a mutação, que leva até 90 minutos, não cabe nesse caminho.

- **Onde e quando.** `.github/workflows/mutation.yml`, uma vez por dia às 3h de Brasília (e por disparo manual), na `development`, com Postgres, Valkey e S3 como os testes do `ci.yml`. `scripts/ci-mutation.mjs` aplica as mesmas regras desta decisão: semente sem linha de base, avanço só com relatório limpo, arquivos provados lembrados, o teto de 90 minutos e a issue `Mutantes sobreviventes na development`.
- **A linha de base** fica no cache do Actions: cada dia salva uma entrada nova com o prefixo `mutation-baseline-`, e o dia seguinte restaura a mais nova. O cache expira com 7 dias sem leitura; sem ele, o dia volta a semear no próprio commit, como sem arquivo.
- **Uma rodada sem relatório** (o processo caiu) fica vermelha e comenta a mesma issue, com o exit code e o link; ela não abre a `Rodada noturna vermelha na development`, que agora é da suíte de cada push.
- **Mutante vivo não pinta mais o `nightly`, mas continua barrando a promoção.** A mutação roda num commit e numa hora diferentes do push, e o status é do commit. Por isso o `publish:pr development` recusa a promoção enquanto a issue `Mutantes sobreviventes na development` estiver aberta, ou quando não consegue lê-la. O "Risco aceito" abaixo continua valendo.
- A noturna local (`bun run ci:nightly`), alternativa à mão, continua mutando com a linha de base da máquina.

## Risco aceito

Um mutante vivo passa a ser descoberto depois do merge, na noite seguinte, e não mais antes. Até o conserto, a `development` tem uma regra sem teste que a mataria, e outros pull requests podem ser construídos sobre ela. A noturna vermelha bloqueia a promoção para a `main`, então nada disso chega ao fundador como verde; mas o conserto vira trabalho novo, às vezes de outro autor. Um dia com mais arquivos do que cabe no teto deixa parte deles para as noites seguintes, sem prova até lá. Avançar a linha de base à mão (`--seed`) deixa de mutar o trecho pulado.

## Alternativas rejeitadas

- **Manter a mutação por PR com o recibo (ADR-0108):** é o gargalo que motivou a decisão.
- **Mutar na noturna o diff do dia num só orçamento de 600 s:** um dia comum não cabe, e a rodada pararia sem prova.
- **Abrir uma issue por sobrevivente:** espalha o que é uma lista do dia; a issue única, atualizada por comentário, guarda o histórico.

## Consequências

- Mais fácil: a publicação de um pull request perde de 5 a 10 minutos de fila.
- Mais difícil: o autor não é barrado por um teste fraco; a lista chega na manhã seguinte, com o número do PR, e alguém precisa escrever o teste.
- O `bun run verify` completo e o comando `test:mutation:changed` à mão continuam medindo o diff, para quem quiser adiantar a prova.

## Como sair do vermelho

- **Sobrevivente real:** um pull request com o teste que o mata. A noite seguinte muta de novo o arquivo (que mudou) e, limpa, avança a linha de base e fecha a issue.
- **Mutante equivalente ou inalcançável:** a marca do ADR-0075 na linha, por pull request, com o motivo.
- **Sobrevivente antigo que não se quer consertar agora, ou um dia grande demais para o teto:** o fundador pode mandar avançar a linha de base com `node scripts/mutation-nightly.mjs --seed origin/development`, aceitando que aquele trecho fique sem prova de mutação; a issue registra o que ficou para trás. Aumentar o teto (`AGORA_MUTATION_NIGHTLY_MINUTES`) para uma noite também esvazia a fila.

## Como reverter

Devolver o passo `test:mutation:changed` ao plano por caminho em `scripts/ci-plan.mjs` e a leitura do recibo em `scripts/ci-local.mjs` (o que este pull request removeu), marcar este ADR como substituído e tirar da noturna o passo `mutation` ou mantê-lo como rede extra. O recibo e a guarda continuam no lugar, então a volta não precisa recriá-los.

## Como é conferido

`scripts/ci-plan.test.mjs`: nenhum plano por caminho, nem o de diff vazio, tem mutação, e o `fullPlan` da noturna tem o passo `mutation` com o commit de partida, sozinho, entre os testes e o build. `scripts/ci-local.test.mjs`: um pull request com código novo fica verde sem passo de mutação nem nota de recibo. `scripts/mutation-nightly.test.mjs`, com git real: a noturna muta arquivo por arquivo o que entrou desde a linha de base, cada sobrevivente leva o PR do merge ou do commit `(#N)`, uma linha anterior fica sem PR, um arquivo sem prova não para os outros, o teto corta o passo e lista o resto sem prova, um arquivo provado e sem mudança não roda de novo, e a linha de base só avança com relatório limpo. `scripts/ci-nightly.test.mjs`: sem linha de base, a noturna a cria no próprio commit e não muta nada, mesmo sem noturna verde e com a `main` antiga; uma tentativa noutro ref não a lê nem a cria; a noturna com um sobrevivente abre a issue com arquivo, linha e PR; a limpa fecha a issue; um relatório de outro commit é ignorado e não move a linha de base; sobreviventes sozinhos não abrem a issue de base vermelha; uma falha do `gh` depois do status verde não muda o resultado. `scripts/mutation-changed.test.mjs`: `--only` restringe o plano a um arquivo.

## Quando rever

Quando o servidor dedicado de CI (ADR-0092) existir, se a lista de sobreviventes crescer mais rápido do que é consertada, ou se a noturna deixar de caber na madrugada.

## Em linguagem simples

O teste que estraga o código de propósito para ver se os testes percebem deixava cada entrega esperando vários minutos. Agora ele roda de noite, sobre tudo o que entrou no dia, e de manhã há uma lista com cada falha, onde ela está e qual entrega a trouxe. As entregas ficam mais rápidas; o custo é descobrir um teste fraco depois de juntar o trabalho, e não antes.
