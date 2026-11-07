# ADR-0108: O `local-ci` aceita o recibo verde de mutação do autor no mesmo commit, árvore e base

Status: proposta; emendada pelo ADR-0114 (#1013): o `local-ci` não tem mais passo de mutação e não lê o recibo, que continua sendo gravado e protegido pela guarda (#973)
Data: 2026-11-07
Origem: #971 (decisão do fundador de 2026-11-07). Emenda o ADR-0087 (o que o `local-ci` verde atesta) e, num ponto, o ADR-0075 (o comando de mutação passa a deixar recibo quando roda sob a trava).

## Contexto

Cada entrega roda a mutação do diff duas vezes: o autor mede antes de entregar, pela trava (`scripts/ci-lock.sh bun run test:mutation:changed`), e o `local-ci` da publicação mede de novo, no mesmo código. Cada rodada leva de 5 a 7 minutos, e a fila do CI local é uma só. O fundador decidiu acelerar a fila aceitando a medição do autor quando ela é, com certeza, a mesma que o CI faria.

## Decisão

- **O recibo.** `test:mutation:changed` rodado com `AGORA_CI_LOCKED` (isto é, pela trava, inclusive dentro de `verify:changed` ou do próprio `local-ci`) grava `~/.local/state/agora/ci/mutation-receipts/<sha>.json`, fora de qualquer worktree, com: o SHA de `HEAD`, se a árvore estava limpa, a merge-base com a base usada (por padrão `origin/development`), a saída, a contagem de cada resultado do Stryker e o início e o fim. A árvore só conta como limpa se `git status --porcelain` estava vazio e `HEAD` era o mesmo no início e no fim; a base é calculada uma vez, no início, como o plano da mutação a calcula. Uma rodada nova no mesmo SHA substitui o recibo, inclusive uma vermelha depois de uma verde.
- **Quando o `local-ci` o aceita.** `scripts/ci-local.mjs`, que o `publish:pr` chama, lê o recibo do SHA do head do pull request e pula só o passo `test:mutation:changed` se, ao mesmo tempo: o SHA do recibo é exatamente o do head; a árvore estava limpa; a base do recibo é a merge-base de `origin/development` com o head, a que a mutação do CI usaria; e a saída foi 0. Qualquer outro caso, inclusive recibo ausente, ilegível ou sem um dos campos, roda a mutação como antes. Os demais passos não mudam.
- **O que fica escrito.** A saída do `ci:local` e do `publish:pr` e o log do PR (`~/.local/state/agora/ci/pr<N>.log`) trazem `note test:mutation:changed taken from the author's receipt: …` ou `note test:mutation:changed runs here: <motivo>`. Com o recibo aceito, a descrição do status `local-ci` termina em `; mutation from the author's receipt`.
- **O merge feito pelo `publish:pr`.** O `publish:pr` traz a `development` antes do CI. Se a `development` não andou desde a medição, o merge não cria commit, o SHA é o medido e o recibo vale. Se andou, nasce um commit de merge com outro SHA, nunca medido, e a mutação roda no CI. Por isso o autor traz a `development` antes de medir.
- **Commit de merge não herda o recibo.** Foi considerado aceitar o recibo do primeiro pai quando o merge só traz mudanças da `development`. Ficou de fora: a mutação depende da árvore inteira, não só das linhas do diff. Um teste que matava um mutante pode ter mudado ou saído na `development`, a seleção de testes alterados do pacote muda com a nova base, e um código vizinho alterado muda o que o mutante faz. Provar que nada disso alcança os pacotes mutados pede analisar dependências entre pacotes, configuração do Vitest e `bun.lock`, o que não é simples nem seguro. A regra fica estrita: só o SHA exato.

## Risco aceito

O resultado do passo de mutação no `local-ci` passa a depender de um arquivo local, que nenhum processo assina. Quem escreve na pasta de estado pode forjar um recibo verde, e a guarda (ADR-0087) não lê essa pasta. Vale o que o ADR-0087 já diz da guarda: é trilho contra engano, não contra um agente determinado. O CI continua rodando todo o resto no commit exato, incluindo `test:scripts` e os testes dos pacotes, e a revisão continua lendo o relatório de mutação. O script de mutação e o `bun.lock` fazem parte da árvore do commit, então o mesmo SHA mede com as mesmas ferramentas; o resto desse risco é o ambiente do autor, que o recibo não registra: um `node_modules` desatualizado; arquivos ignorados pelo git (`.env`, `dist/`, `*.tsbuildinfo`), que `git status --porcelain` não vê e o checkout do CI apaga com `git clean`; e um `--dry-run-timeout-minutes` maior que o padrão, com o qual a rodada do autor termina onde a do CI, com o limite padrão, pararia por tempo.

## Alternativas rejeitadas

- **Manter as duas medições:** é o custo que motivou a decisão.
- **Recibo dentro do worktree ou versionado:** o autor o editaria junto com o código, e ele entraria no diff.
- **Aceitar recibo de outro SHA com o mesmo diff:** a mutação depende da árvore inteira (ver acima).
- **Assinar o recibo:** a chave ficaria na mesma máquina e no mesmo usuário; não muda o risco.

## Consequências

- Mais fácil: a publicação de quem mediu pela trava no commit final, já com a `development` trazida, poupa de 5 a 7 minutos da fila.
- Mais difícil: nada muda para quem não mediu; a mutação roda como antes.
- O `local-ci` rodado de novo no mesmo commit também aceita o recibo que a sua própria rodada anterior deixou, pois o passo dele roda sob a mesma trava.

## Como é conferido

`scripts/ci-local.test.mjs`: o recibo válido pula só a mutação e aparece no status, na saída e no log; SHA diferente (inclusive conteúdo de outro SHA no arquivo deste), árvore suja, base diferente, saída 1 ou 143 e recibo ilegível rodam a mutação. `scripts/publish-pr.test.mjs`, com git real: sem `development` nova o recibo vale; com `development` nova o merge cria outro SHA e a mutação roda. `scripts/mutation-changed.test.mjs`: a rodada sob a trava grava SHA, base, árvore limpa ou suja, saída e contagens, a rodada vermelha substitui a verde, e a rodada sem a trava não grava nada.

## Quando rever

Se aparecer recibo forjado ou um verde do recibo que o CI teria reprovado, se o CI sair desta máquina (o servidor dedicado do ADR-0092), ou se a mutação passar a usar cache incremental.

## Em linguagem simples

O teste que estraga o código de propósito e confere se os testes percebem leva vários minutos e rodava duas vezes por entrega: uma com o autor e outra na publicação. Agora, se o autor rodou esse teste pelo caminho oficial, exatamente na mesma versão do código, sem nada pendente e contra a mesma base, a publicação aproveita o resultado e pula só essa etapa, deixando registrado que pulou. Se qualquer coisa mudou, inclusive a junção automática com o trabalho novo dos outros, o teste roda de novo. O custo aceito é confiar num arquivo que fica na máquina.
