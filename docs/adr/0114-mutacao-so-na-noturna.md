# ADR-0114: A mutação sai do CI de cada pull request e roda só na noturna

Status: proposta
Data: 2026-11-07
Origem: #1013 (decisão do fundador de 2026-11-07). Emenda o ADR-0075 (onde a mutação roda) e o ADR-0108 (o recibo deixa de ser lido).

## Contexto

O `local-ci` rodava `test:mutation:changed` em todo pull request (ADR-0075). O recibo do autor (ADR-0108) só evitava medir duas vezes o mesmo commit; a mutação continuava sendo o passo mais longo de cada publicação, de 5 a 10 minutos, sozinha, numa fila serializada. Com três autores, essa fila virou o gargalo das entregas. O fundador decidiu, em 2026-11-07, tirar a mutação do CI por pull request e rodá-la só de noite, para acelerar as entregas.

## Decisão

- **Por pull request.** O plano do `local-ci` (`scripts/ci-plan.mjs`) não tem passo de mutação, qualquer que seja o diff, e o `local-ci` não lê recibo. O `check:pr` não pede a medição ao autor. O status `local-ci` continua obrigatório para o merge, com todos os outros passos, sem nenhuma outra mudança.
- **Na noturna.** O `fullPlan` da noturna ganha o passo `mutation`, sozinho, depois dos testes e antes do build: `scripts/mutation-nightly.mjs <desde>` muta as linhas TypeScript que entraram na `development` desde a última noturna verde (a última linha `green` de `nightly-history.txt`; sem nenhuma, desde a `origin/main`, onde só entra o que passou numa noturna verde). Cada arquivo roda sozinho, com `test:mutation:changed --base <desde> --only <arquivo>`, no mesmo orçamento de 600 s do ADR-0075, agora por arquivo; a seleção de testes, os operadores e as regras de exceção do ADR-0075 não mudam.
- **O resultado.** `Survived` e `NoCoverage` viram, cada um, uma linha da issue `Mutantes sobreviventes na development`, com arquivo, linha, mutator, resultado e o PR que trouxe a linha (o `git blame` da linha e o primeiro commit da linha principal da `development` que a contém: o merge `Merge pull request #N` ou o commit terminado em `(#N)`). Um arquivo cuja rodada errou, estourou o prazo ou recusou uma exceção entra na mesma issue como "sem prova". A issue é aberta ou recebe um comentário pelo mesmo `openOrUpdateIssue` da noturna, e a noturna que muta limpo a fecha. Qualquer um desses casos deixa o passo, e a noturna, vermelhos; a promoção para a `main` continua exigindo `nightly` verde no commit exato (ADR-0087).
- **O recibo.** A mutação rodada sob a trava continua gravando o recibo do ADR-0108, e a guarda continua recusando um recibo escrito à mão (#973). Nada mais o lê; ficam para não mexer na guarda nesta entrega.

## Risco aceito

Um mutante vivo passa a ser descoberto depois do merge, na noite seguinte, e não mais antes. Até o conserto, a `development` tem uma regra sem teste que a mataria, e outros pull requests podem ser construídos sobre ela. A noturna vermelha bloqueia a promoção para a `main`, então nada disso chega ao fundador como verde; mas o conserto vira trabalho novo, às vezes de outro autor. Um dia com muitos arquivos alonga a noturna, porque cada arquivo tem o orçamento inteiro.

## Alternativas rejeitadas

- **Manter a mutação por PR com o recibo (ADR-0108):** é o gargalo que motivou a decisão.
- **Mutar na noturna o diff do dia num só orçamento de 600 s:** um dia comum não cabe, e a rodada pararia sem prova.
- **Abrir uma issue por sobrevivente:** espalha o que é uma lista do dia; a issue única, atualizada por comentário, guarda o histórico.

## Consequências

- Mais fácil: a publicação de um pull request perde de 5 a 10 minutos de fila.
- Mais difícil: o autor não é barrado por um teste fraco; a lista chega na manhã seguinte, com o número do PR, e alguém precisa escrever o teste.
- O `bun run verify` completo e o comando `test:mutation:changed` à mão continuam medindo o diff, para quem quiser adiantar a prova.

## Como reverter

Devolver o passo `test:mutation:changed` ao plano por caminho em `scripts/ci-plan.mjs` e a leitura do recibo em `scripts/ci-local.mjs` (o que este pull request removeu), marcar este ADR como substituído e tirar da noturna o passo `mutation` ou mantê-lo como rede extra. O recibo e a guarda continuam no lugar, então a volta não precisa recriá-los.

## Como é conferido

`scripts/ci-plan.test.mjs`: nenhum plano por caminho, nem o de diff vazio, tem mutação, e o `fullPlan` da noturna tem o passo `mutation` com o commit de partida, sozinho, entre os testes e o build. `scripts/ci-local.test.mjs`: um pull request com código novo fica verde sem passo de mutação nem nota de recibo. `scripts/mutation-nightly.test.mjs`, com git real: a noturna muta arquivo por arquivo o que entrou desde a última verde, cada sobrevivente leva o PR do merge ou do commit `(#N)`, uma linha anterior fica sem PR, e um arquivo sem prova não para os outros. `scripts/ci-nightly.test.mjs`: a noturna com um sobrevivente abre a issue com arquivo, linha e PR; a limpa fecha a issue; um relatório de outro commit é ignorado; a partida é a última noturna verde. `scripts/mutation-changed.test.mjs`: `--only` restringe o plano a um arquivo.

## Quando rever

Quando o servidor dedicado de CI (ADR-0092) existir, se a lista de sobreviventes crescer mais rápido do que é consertada, ou se a noturna deixar de caber na madrugada.

## Em linguagem simples

O teste que estraga o código de propósito para ver se os testes percebem deixava cada entrega esperando vários minutos. Agora ele roda de noite, sobre tudo o que entrou no dia, e de manhã há uma lista com cada falha, onde ela está e qual entrega a trouxe. As entregas ficam mais rápidas; o custo é descobrir um teste fraco depois de juntar o trabalho, e não antes.
