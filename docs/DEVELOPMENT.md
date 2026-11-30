# Ambiente e validação do Ágora

Referência técnica para executar o projeto em um checkout ou git worktree: ambiente e validação, depois [como rodar em detalhe](#como-rodar-em-detalhe), [demonstrações](#demonstração-do-épico-room-viva), [comandos](#como-testar), [stack](#stack), [migrations](#migrations), [configuração](#configuração), [imagens](#imagens-de-contêiner) e [observabilidade](#observabilidade). Branches e destinos de pull request seguem o [ADR-0016](adr/0016-modelo-de-branches-development-e-main.md). Revisão de código segue [REVIEW.md](REVIEW.md).

## Ambiente de um worktree

Prepare o checkout antes de executar o projeto:

```bash
nvm use
bun install --frozen-lockfile
node scripts/ensure-env.mjs
bun run worktree:env
```

O `.nvmrc` seleciona Node 24 e `packageManager` fixa o Bun. `ensure-env.mjs` cria o `.env`; sem ele os testes falham com `TEST_DATABASE_ADMIN_URL is missing`. `worktree:env` reserva portas próprias para API e web.

Por padrão, o worktree compartilha o Postgres e o Valkey do checkout principal. O `.env` aponta para as portas e para o `compose.yaml` desse checkout. Nesse modo, `bun run infra:down` derruba a infraestrutura compartilhada: execute somente no checkout principal e depois de conferir os consumidores.

Os testes criam bancos exclusivos por execução e podem compartilhar o Postgres. O banco de desenvolvimento é único; uma migration nele afeta todos os consumidores. Quando precisar de isolamento:

```bash
bun run worktree:env --own-infra
bun run infra:up
```

Isso cria um projeto Compose exclusivo e portas livres. `bun run worktree:remove-infra` remove seus containers e volume; execute antes de remover esse worktree. Para voltar ao modo compartilhado, remova a infraestrutura própria e rode `bun run worktree:env --shared`.

## Portões automáticos

O [ADR-0087](adr/0087-portoes-em-git-hook-e-guarda-compartilhada-entre-harnesses.md) define o que vale sem depender de memória. O `bun install` ativa os git hooks de `.githooks/` em todo worktree (`core.hooksPath`).

- **`pre-push`:** recusa push em `development` e `main`; roda Biome nos arquivos alterados e `bun check` nos projetos afetados (ADR-0019). Faça o push do commit que está no worktree, sem alteração pendente nos arquivos do diff.
- **`pre-commit`:** recusa segredo no que está em stage. Valor falso de teste é montado em tempo de execução, para nunca aparecer inteiro no código.
- **Guarda de comandos (`scripts/agent-hooks/guard.mjs`):** é chamada pelo Claude Code e pelo Codex antes de cada comando. Recusa merge sem o CI do Actions verde no head do PR (as execuções mais novas do `ci.yml` e do `pr-format.yml` daquele PR e commit, regra em `scripts/agent-hooks/actions-gate.mjs`), `publish:pr --local-ci` vindo de agente, merge ou PR para a `main`, deploy em produção, `--no-verify` e edição à mão de arquivo protegido. Toda recusa diz o motivo e o caminho certo. Erro interno dela deixa o comando passar e fica em `~/.local/state/agora/agent-guard-errors.log`.

**No Codex,** hook de projeto só roda em projeto confiável e com o hash aprovado em `/hooks`, por caminho de worktree. Por isso, a guarda entra por uma entrada de usuário em `~/.codex/hooks.json`, que chama a guarda do worktree atual e é aprovada uma vez, pelo fundador. Máquina sem essa entrada aprovada fica só com os git hooks.

## Validação do diff

Enquanto trabalha, e antes de entregar a branch, conclua `bun install --frozen-lockfile`, `bun run verify:changed` e `bun run check:pr <arquivo> --before-review`. O flag dispensa só a revisão independente, que o CI local confere sem ele. Em issue M ou G, o plano é comentado na issue antes do código, e o check confere. Registre comandos e resultados na descrição. O histórico publicado fica como está: corrija com um commit novo e envie com `git push` simples, sem rebase, amend nem `--force` numa branch já enviada. `verify:changed` compara com `origin/development`, incluindo alterações não commitadas e arquivos novos, e seleciona os checks e testes afetados, sem executar e2e enquanto não houver servidor dedicado de CI ([ADR-0092](adr/0092-e2e-nightly-only-until-dedicated-ci.md), #842). Mudança apenas em documentação não seleciona testes de pacote.

O teste de mutação segue o [ADR-0075](adr/0075-diff-mutation-testing.md) e roda só na mutação diária do Actions, sobre o que entrou na `development` desde a linha de base da mutação ([ADR-0114](adr/0114-mutacao-so-na-noturna.md), #1013): nem o `local-ci` nem o `check:pr` pedem a medição ao autor. Medir o próprio diff antes de entregar continua possível e adianta o que a mutação diária acharia. Use a ferramenta atual em vez de repetir manualmente um procedimento antigo. Quando os testes do plano levam mais de 5 minutos antes do primeiro mutante, o comando para com "the initial test run … did not end"; dê mais tempo com `bun run test:mutation:changed --dry-run-timeout-minutes <minutos>`, dentro do limite total de 10 minutos.

Rodada pela trava (`scripts/ci-lock.sh bun run test:mutation:changed`), a mutação ainda deixa um recibo em `~/.local/state/agora/ci/mutation-receipts/<sha>.json` ([ADR-0108](adr/0108-local-ci-aceita-o-recibo-de-mutacao-do-autor.md)), mas o `local-ci` não o lê mais, porque não tem passo de mutação para substituir (ADR-0114). A guarda continua recusando recibo escrito à mão (#973).

## Antes do merge

O caminho único de publicar é `bun run publish:pr <branch> <arquivo-da-descrição>` (ADR-0087, emenda da #1148). Ele acha o worktree da branch, traz a `development`, roda `check:pr`, atualiza a descrição do pull request aberto para a `development` se ela mudou, envia a branch, abre o pull request se ainda não houver, espera o CI do Actions naquele commit exato e faz o merge só com as execuções mais novas do `ci.yml` e do `pr-format.yml` daquele pull request e commit verdes (depois de uma descrição nova, só conta um `pr-format` posterior a ela) e com a base ainda na `development`. A suíte não roda na máquina. A saída traz o id e o link de cada execução usada (`ACTIONS_RUN`, `ACTIONS_GREEN`). Vermelho, cancelado, nenhuma execução do commit em 5 min ou mais de 60 min param a publicação: corrija e publique de novo, ou, se a falha foi do runner, `gh run rerun <id>` e publique de novo. Só depois de o GitHub responder `merged=true` ele apaga a branch, a infraestrutura própria e o worktree. Conflito, CI vermelho, `development` que andou durante a execução, commit novo no worktree durante a execução ou merge recusado param tudo e não limpam nada; a saída diz o que fazer. Trabalho que aparece no worktree durante o próprio merge também não é apagado: o pull request entra, e a saída traz `CLEANUP_SKIPPED`.

**Reserva: o CI local, só por decisão do fundador.** Quando o Actions estiver fora do ar (execuções que não começam, runners da Blacksmith indisponíveis, cobrança bloqueada), o autor para e pergunta ao fundador; não troca de caminho por conta própria. Só o fundador decide usar a reserva, e ele mesmo roda `bun run publish:pr <branch> <descrição> --local-ci`, que refaz o caminho anterior: roda o CI local e faz o merge com o status `local-ci` verde naquele commit exato. A guarda recusa `--local-ci` a agentes. A decisão e o motivo ficam na descrição do pull request.

No caminho de reserva, o CI local carrega `scripts/ci-plan.mjs` do checkout que chama o `publish:pr`, e não da branch que julga, no momento em que o comando começa (#1129). O merge da `development` que o `publish:pr` faz depois não troca o plano já carregado, nem quando ele é chamado do worktree da própria branch. Por isso, com `--local-ci`, ele recusa, antes de tocar em qualquer coisa, um checkout atrás de `origin/development`, inclusive esse worktree: traga a `development` para ele (`git -C <checkout> merge origin/development`) e publique de novo.

**Pull request que muda o plano do CI** (`scripts/ci-plan.mjs` ou outro script que o `ci:local` importa), no caminho de reserva: o Actions já lê o plano do commit que julga. De um checkout em dia com a `development`, ele é julgado pelo plano atual, que é o padrão. Se o plano atual o reprova justamente pelo que a mudança corrige, como na #1124, o autor para e pergunta ao fundador; só o fundador decide publicar do worktree do próprio pull request, já em dia com a `development`, para que ele seja julgado pelo plano novo. A decisão fica registrada na descrição do pull request.

`bun run ci:local <PR>` é só a verificação, e não libera merge fora da reserva: roda no commit do pull request e publica `local-ci`, com `success`, `failure` ou, quando a máquina não pôde julgar o código (sem disco, infraestrutura fora do ar), `error`. Ele recusa branch atrás da `development`. Roda um por vez, com trava em `~/.local/state/agora/ci/`, onde também ficam os logs, num único worktree de CI (`agora-wt-ci`), que não deve ser usado para outra coisa. Usa a infraestrutura compartilhada, sem tocar nela; só um diff em `compose.yaml` ou `docker/` sobe uma própria, removida ao fim. O `.env` de quem chama não passa para os passos. Exige Node 24 (`nvm use`) e não atende promoção para a `main`.

| Sempre roda | Conforme o diff |
| --- | --- |
| Instalação, auditoria, checks estáticos com lint inteiro, typecheck inteiro, `test:scripts`, a prova de startup do latency lab (`test:latency-startup`, sozinha, depois deles), formato do pull request | Testes do pacote alterado e dos que dependem dele; build; orçamento do bundle da web; imagens; Rust; modelo de arquitetura |

As regras estão em `scripts/ci-plan.mjs`:

- **Só documentos:** só a primeira coluna.
- **Teste alterado:** só os testes do pacote. **Spec ou helper de e2e alterado:** sem execução de jornadas.
- **Código em `apps/`, `packages/` ou `rust/`:** testes dos pacotes afetados e seus dependentes, build e Rust conforme o caminho; sem e2e.
- **Imagens:** só com Dockerfile, nginx, `bun.lock`, compose, `docker/`, o script de smoke ou dependência de produção.
- **`package.json`:** mudança só em `scripts` não seleciona nada. Dependência de desenvolvimento roda os testes do pacote. Dependência de produção ou catálogo roda também build e imagens.
- **Caminho que nenhuma regra conhece:** testes de todos os pacotes, Rust e build. Um diff vazio mantém o plano completo, exceto e2e.

O e2e não roda em pull request, por decisão do fundador em 2026-11-04 (#842, ADR-0092); roda inteiro a cada push na `development`, no `ci.yml` (#1086). Um PR pode quebrar uma jornada e só o push depois do merge pega. `e2e/spec-map.json`, a seleção por caminho e a dependência da jornada de permissões em `library-na-room` ficam preservados para a volta; quem cria um spec mantém o mapa atualizado. `bun run test:e2e <spec>` continua disponível à mão. Os demais passos e os portões de push, merge e promoção não mudam.

Passos em paralelo: checks e a nova tentativa ficam limitados à metade dos núcleos, e as suítes de teste rodam em pares, porque dividem o Postgres com a máquina toda. A mutação não está no plano do pull request; na noturna, roda sozinha, porque reescreve as fontes (ADR-0114). Um passo que falhou só por tempo esgotado, com a máquina carregada, roda de novo uma vez, depois que ela acalma.

### Suíte inteira e status `nightly`

Todo push na `development` roda no `ci.yml` (Blacksmith, ADR-0130) a suíte inteira: o plano completo, com imagens, Rust e todo o e2e em 4 shards, cada spec inteiro num shard, repartidos pela duração medida (`scripts/e2e-shards.mjs` e `e2e/durations.json`, que se atualiza com os tempos de uma execução real quando um shard passar muito dos outros). Cada shard tem orçamento de 12 minutos (#1090): o preparo da stack, cerca de 4,5 minutos, mais até 250 s de jornadas, com margem; é estimativa até a primeira execução em push medir os shards. Quando a execução termina, o workflow `nightly-status.yml` (disparado por `workflow_run` na conclusão do `ci.yml`, fora de pull request) publica o status `nightly` no commit exato: `success` só com todos os jobs verdes, o `Time budgets` incluído; um job vermelho, pulado, cancelado ou acima do orçamento, mesmo só depois do próprio passo de orçamento, dá `failure`, com os nomes e o link da execução (`scripts/ci-nightly-status.mjs`, ADR-0087 emendado no #1086). Ele lê a execução terminada, de fora: um job dentro dela publicaria antes da própria limpeza e do próprio orçamento. Só julga a tentativa que disparou o evento, e só se ela ainda é a última e está concluída (uma nova tentativa publica por si); verde pede ainda a conclusão `success` da execução e o `Time budgets` entre os jobs. Se o commit ainda é a cabeça da `development`, o mesmo workflow abre ou atualiza a issue `Rodada noturna vermelha na development` num vermelho, e a fecha num verde. Enquanto essa issue estiver aberta, o `publish:pr` avisa com `BASE_RED` que a base está vermelha, sem impedir a publicação, porque o pull request pode ser o conserto. Um disparo manual do `ci.yml` (`gh workflow run ci.yml --ref <branch>`) roda a mesma suíte e publica o mesmo status no commit da branch, sem mexer na issue.

### Mutação diária

`.github/workflows/mutation.yml` roda uma vez por dia, às 3h de Brasília, a mutação (`scripts/ci-mutation.mjs`, que chama `scripts/mutation-nightly.mjs`) sobre as linhas TypeScript que entraram na `development` desde a linha de base da mutação, guardada no cache do Actions (prefixo `mutation-baseline-`). Sem linha de base (primeira vez, ou cache expirado depois de 7 dias sem leitura), o dia a cria no próprio commit e não muta nada. Cada arquivo roda sozinho, com até 600 s (ADR-0075), e o passo inteiro tem um teto de 90 minutos (`AGORA_MUTATION_NIGHTLY_MINUTES`); o que o teto corta entra como "sem prova" e fica para o dia seguinte. Antes de mutar, `scripts/ci-mutation.mjs` prepara os binários do Temporal (#1139), porque o Stryker roda o vitest sem o `test` dos pacotes; um preparo que falha é uma rodada sem relatório. Sobrevivente, mutante sem cobertura, arquivo sem prova ou uma rodada sem relatório deixam o workflow vermelho e abrem ou atualizam a issue `Mutantes sobreviventes na development`, uma linha por mutante, com arquivo, linha, mutator e o PR que trouxe a linha. Só um relatório limpo avança a linha de base e fecha a issue; num relatório vermelho, os arquivos que passaram ficam anotados e não rodam de novo enquanto não mudarem. A mutação não muda o status `nightly`, mas a promoção para a `main` para enquanto essa issue estiver aberta ([ADR-0114](adr/0114-mutacao-so-na-noturna.md), emenda do #1086).

### Rodada noturna local, à mão

Quando o Actions não roda, `bun run ci:nightly` faz o mesmo na máquina: a suíte inteira, com imagens, todo o e2e e a mutação, na `development`, com infraestrutura própria e na mesma trava do `ci:local`, e publica o mesmo status `nightly` e as mesmas issues. A mutação dela usa a linha de base da máquina, em `~/.local/state/agora/ci/mutation-baseline` (`node scripts/mutation-nightly.mjs --seed [ref]` a fixa à mão; `AGORA_CI_NIGHTLY_REF` tenta outro ref sem lê-la nem movê-la). O último log é `~/.local/state/agora/ci/nightly.log`, e `nightly-history.txt`, ao lado, guarda uma linha por execução. O timer do systemd em `scripts/systemd/` deixou de ser necessário com o `ci.yml` (#1086).

### E2e instável

Na rodada noturna, toda jornada e2e que falha roda de novo uma vez, com a máquina calma. Se falhar de novo, o passo fica vermelho, esteja ela na quarentena ou não. Se passar, é instabilidade: não bloqueia e fica no registro local (`flaky-ledger.txt`). A partir da segunda instabilidade, o CI abre ou atualiza a issue da jornada, com comandos e traces a preencher.

O registro não põe ninguém em quarentena. A lista `e2e/quarantine.txt` só muda por commit revisado, com o spec, o título e a issue. Estar nela só significa que a jornada já tem issue, e o CI deixa de avisar sobre ela: a quarentena não adiciona `.skip` ou retry ao teste e não transforma falha reproduzível em aprovação. A issue registra a causa e a prova da correção antes de o teste sair da lista.

### Merge da `development` depois da revisão

Um merge com `development` que altere código depois da revisão exige conferir o intervalo novo, inclusive chamadores fora do diff original. Só documentos e merge sem conflito dispensam essa conferência.

### GitHub Actions

O `ci.yml` roda em todo pull request e em todo push na `development`, e o `pr-format.yml` em todo pull request, nos runners da Blacksmith, e são o portão de merge na `development` desde a #1148 ([ADR-0130](adr/0130-ci-no-actions-em-sombra-na-blacksmith.md) e ADR-0087, emendados): uma execução só conclui `success` quando cada job passou ou foi pulado pelo próprio `if`. `node scripts/ci-shadow.mjs [--days 14] [--json]` lista, por commit, onde os dois discordam, com p50 e p95 de cada um nos commits que têm os dois; divergência é defeito de um dos dois, e se investiga. Os jobs saem do mesmo plano do `local-ci` (`scripts/ci-plan.mjs`), por `node scripts/ci-matrix.mjs` (#1084): cada passo vira um job paralelo, com o seu próprio orçamento de tempo (ADR-0015, #1090: o passo final "Time budget" falha o job acima dele, e o job "Time budgets", último do `ci.yml` e do `pr-format.yml`, falha a execução quando a duração inteira de um job passa dele) — audit, estático, typecheck e build sem banco; `test:scripts` (com a prova de startup do latency lab no fim do mesmo job) e um job por pacote, cada um com Postgres, Valkey e S3 próprios; Rust; arquitetura; e as imagens em quatro grupos do `scripts/smoke-images.sh` (`api-web`, `run-worker`, `core-connectors`, `credentials`). O formato do pull request é o job do `pr-format.yml`. Num pull request roda o que o diff alcança entre os jobs que cabem no orçamento (`PULL_REQUEST_JOBS` em `scripts/ci-matrix.mjs`, #1090), mais os testes de `apps/web` e `apps/api`, com o orçamento da suíte inteira, quando o diff toca `packages/contracts` (#1211), e os testes de guarda sem banco (`readers <pacote>`), tanto os que o diff alcança quanto os de cada pacote cuja suíte inteira o diff alcança mas não roda no pull request (`packageGuards`, #1280); num push na `development`, a suíte inteira, inclusive os testes pesados, o Rust e as imagens, que não rodam no pull request, com o e2e em 4 shards; no fim, o `nightly-status.yml` publica o status `nightly` ([Suíte inteira e status `nightly`](#suíte-inteira-e-status-nightly)). O `mutation.yml` roda uma vez por dia ([Mutação diária](#mutação-diária)). A atualização semanal das skills e o relatório de branches paradas só rodam quando disparados.

## Número repetido de migration ou de ADR

**Número repetido de migration ou de ADR.** Quando dois pull requests abertos criam o mesmo número, quem entra por último renumera, depois de trazer a `development`:
  - Migration: as migrations da `development` ficam como estão, e a sua é gerada de novo por cima delas. A sua e a da `development` podem ter o mesmo nome de arquivo, e então apagar "o seu `.sql`" apaga o da `development`. Rode num comando só, porque a lista dos seus arquivos é feita antes do merge (se você já trouxe a `development`, troque `HEAD` por `HEAD^1` na primeira linha e pule o `git merge`):

    ```bash
    mine=$(git diff --name-only --diff-filter=A origin/development...HEAD -- packages/domain/migrations)
    git merge origin/development   # conflict in migrations/ is expected
    git checkout origin/development -- packages/domain/migrations
    for f in $mine; do git cat-file -e "origin/development:$f" 2>/dev/null || git rm -fq "$f"; done
    bun run db:generate --name <name>
    git add packages/domain/migrations
    git diff --cached --name-status origin/development -- packages/domain/migrations
    ```

    O `checkout` devolve os arquivos da `development`, inclusive os de mesmo nome que os seus; o laço apaga só os seus que a `development` não tem; o `db:generate` gera, com o próximo número, só a diferença entre o último snapshot da `development` e o seu schema. A última linha tem de mostrar só `A` (o seu `.sql` e o snapshot novo) e `M` no `meta/_journal.json`: um `D`, ou um `M` num `.sql`, quer dizer que uma migration da `development` foi apagada ou mudada, e você recomeça do `checkout`. Se você tinha editado o SQL gerado à mão, refaça a edição no arquivo novo. A pasta `meta` sai do gerador, nunca da mão.
  - ADR: renomeie o arquivo para o próximo número livre e troque o número em todo lugar que o cita (`git grep -n <número>` acha o `ADR-<número>` e os links para o arquivo). Cada pull request passa sozinho; o `bun run check:docs` acusa os dois arquivos assim que estão na mesma árvore, seja na `development` depois dos dois merges, seja no seu pull request depois de trazer a `development`.

## Promoção para a `main`

A promoção exige a suíte inteira verde no commit (ADR-0087). O `ci.yml` publica o status `nightly` em cada commit da `development` que recebe push, e `bun run publish:pr development <descrição>` recusa abrir o pull request para a `main` sem `success` nesse commit exato, ou com a issue `Mutantes sobreviventes na development` aberta. Sem o status (o Actions não rodou), rode `bun run ci:nightly`. O comando só abre ou atualiza o pull request; o merge é do fundador, e a guarda recusa o comando a agentes. O plano do GitHub não tem proteção de branch, então nada impede um merge direto pela página: lá, confira o status `nightly` no commit.

A promoção de `development` para a `main` (ADR-0016) leva junto uma retro: o "Retorno sobre as instruções" dos pull requests vira proposta de mudança, em vez de ficar parado na descrição. Quem prepara a promoção faz, antes:

1. **Reúne o retorno.** A data da última promoção sai de `gh pr list --base main --state merged --limit 1 --json mergedAt`; os pull requests desde ela, de `gh pr list --base development --state merged --search "merged:>=<data>" --limit 200 --json number,body`. Fica a seção "Retorno sobre as instruções" de cada um, menos as que dizem "Nada".
2. **Lê as recusas.** As issues das retros anteriores (`gh issue list --state all --search "Retro da promoção in:title"`) registram o que o fundador recusou. Proposta recusada não volta, salvo com fato novo, dito na proposta.
3. **Roda a skill `retro` sobre esse material.** Ela só carrega pelo nome (`/retro`, ou lendo `.agents/skills/retro/SKILL.md`). Cada proposta vira check, regra ou ponteiro, e cita os pull requests de origem.
4. **Abre uma issue** chamada `Retro da promoção de <data>`, no modelo de `docs/agents/issue-tracker.md`, com uma proposta por item. Sem retorno nenhum, a issue não é aberta, e a descrição da promoção diz isso.
5. **Registra a resposta.** O fundador responde a cada proposta na issue; a recusada fica escrita nela, com o motivo, antes de a issue fechar. A aceita vira issue de trabalho.

A descrição do pull request da promoção cita a issue da retro.

## Recursos locais

Confira `df -h / /tmp` antes de preparar infraestrutura própria; preserve pelo menos 15 GB livres. Remova somente recursos do trabalho já entregue, sem limpar caches ou recursos Docker compartilhados.

`bun run branches:prune --dry-run` mostra a limpeza de branches e worktrees entregues. Antes de remover um worktree com `.codex/` local, preserve essa configuração em `~/.config/agora/codex-backup-<nome>`. Remova a infraestrutura própria com `bun run worktree:remove-infra` antes do worktree. Trabalho não salvo, branch nunca publicada e alterações de terceiros permanecem preservados.

## Como rodar em detalhe

O início rápido está no [README](../README.md#como-rodar).

### Com a Library: `bun run dev:library`

O `bun run dev` não sobe a Library, e sem ela "New collection" e o envio de arquivo dizem "The Library is unavailable right now." (#652). Para trabalhar com Collections, arquivos, Connections e agents com dados:

```bash
bun run dev:library
```

Ele faz o mesmo que o `bun run dev` e, além disso:

1. sobe o servidor S3 com `docker compose`;
2. constrói o Core e o cofre (Connection Credentials), que são Rust, a partir dos Dockerfiles deles, e os sobe como containers do perfil `library` do `compose.yaml`, em `http://localhost:3100` e `http://localhost:3200`. Não precisa de Rust instalado. A primeira construção leva alguns minutos; as seguintes usam o cache do Docker. Cada um aplica as próprias migrations ao subir;
3. sobe os Connectors do código-fonte, em `http://localhost:3300`, ao lado da API, da web e do run worker.

As variáveis vêm do `.env`, como as dos outros serviços. O `.env.example` já traz o que a Library precisa para rodar na máquina, com o embedder falso do Core (`CORE_EMBEDDER=fake`), que não precisa de chave. Conectar o Notion ou o Drive pede os clientes OAuth do cofre (`CREDENTIALS_NOTION_*`, `CREDENTIALS_GOOGLE_*`); o envio de arquivo funciona sem eles. Para conferir: entre como Owner, abra Library → Connections → Files e envie um `.md`. Ele aparece como "Queued" e, em segundos, como "Indexed".

`Ctrl+C` encerra a API, a web, o run worker e os Connectors. O Core e o cofre continuam no ar, como Postgres e Valkey. `docker compose --profile library stop core credentials` para os dois.

### Entrar sem OAuth, só na sua máquina

Para ver as telas sem cadastrar clientes OAuth, suba assim:

```bash
NODE_ENV=development DEV_SIGN_IN=true bun run dev
```

Além dos passos acima, o comando grava os dados de exemplo (`bun run db:seed`; rodar de novo completa o que uma execução interrompida deixou e não duplica nada): dois workspaces, Acme e Globex, cada um com uma Owner ou um Owner e um member, e Rooms com mensagens. A página de entrada ganha "Sign in as…" com essas pessoas; um clique entra como ela e leva à página inicial do workspace dela. Entrar como Ana (Acme) e abrir o endereço de uma Room de Globex responde "Room not found": é o isolamento entre workspaces. A API loga um aviso ao subir assim, e recusa subir com `DEV_SIGN_IN=true` em qualquer `NODE_ENV` que não seja `development` ([ADR-0027](adr/0027-entrada-sem-provedor-so-em-desenvolvimento.md)).

`Ctrl+C` encerra a API, a web e o run worker, e `kill` no `bun run dev` também: nenhum fica para trás segurando a porta. Se um deles cai, os outros são encerrados e o comando sai com erro. Postgres, Valkey e Temporal continuam no ar; `bun run infra:down` derruba todos.

Ao receber `SIGTERM` ou `SIGINT`, a API para de aceitar conexões, fecha as ociosas e deixa os requests em andamento terminarem antes de fechar Postgres e Valkey. `SHUTDOWN_TIMEOUT_MS` define um único prazo para toda essa sequência (padrão: 10.000 ms; inteiro de 1 a 2.147.483.647). Encerramento limpo sai com código 0; falha ou prazo esgotado sai com código 1. No prazo esgotado, o log registra o limite e o número de conexões HTTP ainda abertas. Sinais repetidos mantêm o primeiro prazo.

O servidor de chave-valor é o [Valkey](https://valkey.io), que fala o mesmo protocolo do Redis ([ADR-0017](adr/0017-valkey-no-lugar-do-redis.md)). A biblioteca de conexão continua sendo `@redis/client`, e por enquanto o serviço do `compose.yaml`, as variáveis (`REDIS_URL`, `REDIS_PORT`, `TEST_REDIS_URL`), os arquivos e a resposta de `/health` ainda dizem "Redis": a renomeação vem num pull request próprio. Onde este documento diz Redis, o servidor é o Valkey.

Se alguma porta já estiver ocupada na sua máquina, troque-a no `.env` (`POSTGRES_PORT`, `REDIS_PORT`, `TEMPORAL_PORT`, `TEMPORAL_UI_PORT`, `PORT`, `WEB_PORT`) e ajuste os endereços que a usam no mesmo arquivo.

Num git worktree, rode `bun run worktree:env` antes do `bun run dev`: ele escolhe portas livres para a API e a web e aponta o worktree para o Postgres e o Valkey do checkout principal. Para um Postgres e um Valkey só do worktree, use `bun run worktree:env --own-infra`. As regras estão em [Ambiente de um worktree](#ambiente-de-um-worktree).

### Call interna na máquina

A call da Room ([ADR-0138](adr/0138-call-interna-na-room-por-livekit.md)) roda local com um servidor LiveKit em Docker, sem conta no LiveKit Cloud (#1219). Num arquivo `livekit.yaml` fora do repositório, ponha `port: 7880`, `rtc` com `tcp_port: 7881`, `port_range_start: 50000`, `port_range_end: 50100`, `use_external_ip: false` e `node_ip: 127.0.0.1`, `keys` com uma chave e um segredo de 32 caracteres ou mais, e `webhook` com essa chave e a URL `http://localhost:<WEB_PORT>/api/internal/call-media/webhooks`, o mesmo caminho do staging, pelo proxy da web. Suba com `docker run -d --network host -v $PWD/livekit.yaml:/livekit.yaml livekit/livekit-server:v1.9.4 --config /livekit.yaml`. Depois:

- `bun run dev` com `LIVEKIT_URL=ws://localhost:7880`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `CALL_BRIDGE_TOKEN` (32 caracteres ou mais), `CALLS=on` e `CALL_MEDIA_URL=ws://localhost:7880` no ambiente, que vale sobre o `.env`;
- num terminal próprio, `bun run --cwd apps/call-bridge dev` com `CALL_BRIDGE_API_URL=http://localhost:<PORT>` e o mesmo `CALL_BRIDGE_TOKEN`.

Ouvir e responder pede uma `OPENAI_API_KEY` de verdade: com o placeholder, o bridge loga `call listening lost` com `errorCode: "INVALID_API_KEY"`. Para duas pessoas sem microfone, o Chromium do Playwright toca um `.wav` como microfone (`--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<arquivo>`).

Para medir a web com as metas do épico #449: `bun run measure:web` (Node 24, Linux com `taskset` e Chromium do Playwright instalado por `bunx playwright install chromium`). Faz um build de produção temporário, simula só a API na borda de rede, mede cinco execuções por perfil e limpa navegador, porta e build, inclusive com Ctrl+C. Não precisa de Postgres, Valkey nem API real e não roda no `verify`. Veja o [método e os limites](MEASURE-WEB.md); `--profile mobile` ou `--profile desktop` isola uma passada, e `--plain` reproduz a auditoria sem compressão.

## Demonstração do épico Room viva

Este roteiro mostra a primeira etapa do produto funcionando de ponta a ponta: duas pessoas conversam numa Room, chamam o agent Atlas, o serviço que executa o agent é reiniciado no meio de uma resposta e o Owner do workspace lê a Room sem ser membro. Leva uns 15 minutos. Tudo roda na sua máquina, com dados fictícios, e nenhum modelo de verdade é chamado. O mesmo roteiro roda sozinho no teste `bun run test:e2e` (`e2e/room-viva.spec.ts`).

### Pré-requisitos

- O que o [início rápido](../README.md#como-rodar) pede: Node.js 24, o Bun do `package.json` e Docker com `docker compose`.
- Um navegador com uma janela anônima, ou dois navegadores diferentes (Chrome e Firefox, por exemplo): cada pessoa precisa de uma sessão própria, e duas abas da mesma janela dividem a sessão.
- Três terminais abertos na pasta do repositório.
- Nenhuma chave de modelo. O roteiro usa um provedor de modelos simulado (`bun run demo:model`), que responde sempre o mesmo resumo depois de 15 segundos. Para usar a OpenAI de verdade, ponha uma `OPENAI_API_KEY` no `.env` e pule o terminal 2; a resposta do agent muda e chega mais rápido, e aí reinicie o worker logo depois de enviar a mensagem do passo 5.

### Preparação

1. **Terminal 1**, a API, a web, o banco e o Temporal, sem o run worker:

   ```bash
   bun install
   NODE_ENV=development DEV_SIGN_IN=true DEV_RUN_WORKER=false bun run dev
   ```

   Espere as linhas da API e da web pararem de aparecer. O comando também grava os dados de exemplo de "Entrar sem OAuth" (Acme e Globex).

2. **Terminal 2**, o provedor de modelos simulado: `bun run demo:model`. Ele mostra `demo model: listening on http://127.0.0.1:4010/v1`. Se a porta 4010 estiver ocupada, use outra com `DEMO_MODEL_PORT=4011 bun run demo:model` e troque o endereço no passo seguinte.

3. **Terminal 3**, os dados da demonstração e depois o run worker:

   ```bash
   DEV_SIGN_IN=true bun run demo:seed
   OPENAI_BASE_URL=http://127.0.0.1:4010/v1 bun run --cwd apps/run-worker dev
   ```

   O `demo:seed` termina com a linha `demo data in place`. Ele cria o workspace Northwind com três pessoas, Helena Prado (Owner), Igor Santos e Julia Reis, o agent Atlas e a Room "Launch planning" com quatro mensagens. Rodar de novo não duplica nada nem falha. O worker está pronto quando escreve `run worker started`.

4. Abra `http://localhost:5173` (ou a porta de `WEB_PORT` no `.env`) num navegador e na janela anônima. A página de entrada mostra a seção "Sign in as…" com todas as pessoas de exemplo.

### Os sete passos

1. **Duas pessoas entram no mesmo workspace.** No navegador A, clique em "Igor Santos"; no B, em "Julia Reis". As duas caem em Work, com "Northwind" no topo da barra lateral e a Room "Launch planning" na lista.
2. **Igor cria uma Room e adiciona Julia e o Atlas.** No A, clique em "New room", dê o nome "Launch day" e clique em "Create room". A Room abre vazia, com "This is the start of Launch day". Clique em "Add people", marque Julia Reis e clique em "Add 1 member"; depois em "Add agent", marque Atlas e clique em "Add 1 agent". A conversa mostra "Igor Santos added Julia Reis" e "Igor Santos added Atlas". No B, a Room "Launch day" entra na lista quando Julia volta à janela (ou em até 30 segundos); abra-a.
3. **As duas trocam mensagens.** Comece a escrever no A sem enviar: acima da caixa de texto do B aparece "Igor Santos is typing…". Envie, responda pelo B e mande mais uma pelo A. As duas janelas mostram as mesmas mensagens na mesma ordem.
4. **Igor chama o Atlas.** No A, escreva `@Atl`, escolha "Atlas" na lista que abre e complete: `@Atlas resuma o que combinamos`. Envie. Nas duas janelas aparece "Atlas is writing…"; uns 15 segundos depois a resposta entra inteira, de uma vez ("Here is what you agreed on: …"), e a linha some.
5. **O run worker é reiniciado no meio de uma resposta.** No A, envie `@Atlas liste os próximos passos`. Assim que aparecer "Atlas is writing…", vá ao terminal 3, aperte `Ctrl+C` e, com o worker encerrado (`run worker stopped`), rode de novo `OPENAI_BASE_URL=http://127.0.0.1:4010/v1 bun run --cwd apps/run-worker dev`. A linha "Atlas is writing…" pode sumir enquanto o worker está parado. Uns 15 segundos depois de `run worker started`, a resposta chega nas duas janelas, uma vez só: a Room tem duas respostas do Atlas, não três.
6. **Julia fecha e reabre o navegador.** Feche o navegador B inteiro (ou a janela anônima). No A, envie duas mensagens. Reabra o B, entre de novo como Julia Reis se pedir, e abra "Launch day": estão lá as duas mensagens que ela perdeu, na ordem, nenhuma repetida.
7. **O Owner lê a Room sem ser membro.** Num terceiro navegador, ou depois de sair (menu com o nome da pessoa, embaixo à esquerda), entre como "Helena Prado". Em "Manage", abra "All rooms" e clique em "Launch day": a conversa inteira aparece, com a faixa "Read-only" e "You're reading as a workspace Owner". Volte a "All rooms" e abra a aba "Access log": há uma linha com Helena Prado, Launch day e a data e a hora da abertura. Em "Runs", os dois runs do Atlas nos passos 4 e 5 aparecem como "Done", com duração e custo estimado.

### Depois dos sete passos

- **Provedor fora do ar.** Pare o terminal 2 (`Ctrl+C`) e mencione o Atlas de novo. Depois de algumas tentativas (uns 15 segundos), a Room mostra "Atlas couldn't respond", com "Try again" e "Dismiss", e a conversa segue normalmente. Não aparece uma mensagem do agent nem o motivo técnico: é uma linha de estado, e nada é postado; o motivo fica para o Owner, em "Runs" (ADR-0036, ADR-0040). Suba o `demo:model` de novo e clique em "Try again": a linha some, aparece "Atlas is writing…" e, uns 15 segundos depois, a resposta entra uma vez só.
- **Pessoa de fora do workspace.** Copie o endereço da Room "Launch day", saia e entre como "Carla Dias" (workspace Globex). Abrir o endereço mostra "Room not found".
- **O trace do reinício.** O worker só manda traces com as variáveis `OTEL_*`; sem elas, nada sai da máquina. Para ver o passo 5 no Grafana Cloud, suba o worker do terminal 3 (as duas vezes) com as mesmas `OTEL_EXPORTER_OTLP_ENDPOINT` e `OTEL_EXPORTER_OTLP_HEADERS` do `run-worker` do staging ([`docs/staging.md`](staging.md)) e `OTEL_RESOURCE_ATTRIBUTES=deployment.environment=demo`, para separar dos traces do staging. No Grafana, em Explore, escolha o Tempo (`grafanacloud-traces`) e busque `{ resource.service.name = "agora-run-worker" && name = "RunActivity:generateReply" }`. O trace do run do passo 5 tem dois spans `RunActivity:generateReply` com o mesmo `agora.run.id`: o primeiro, interrompido no reinício, e o segundo, que termina com a resposta.
- **Encerrar.** `Ctrl+C` nos três terminais. Postgres, Valkey e Temporal continuam no ar; os dados ficam no volume do Postgres, e o `demo:seed` pode rodar de novo da próxima vez. Para derrubá-los, depende de onde você está:
  - **No checkout principal, ou num git worktree com infraestrutura própria** (`bun run worktree:env --own-infra`): `bun run infra:down`. No worktree, `bun run worktree:remove-infra` apaga também os containers e o volume dele.
  - **Num git worktree com a infraestrutura compartilhada** (o padrão do `bun run worktree:env`): não rode `bun run infra:down`. O `.env` desse worktree aponta para o `compose.yaml` do checkout principal, e o comando derrubaria os containers que o checkout principal e os outros worktrees usam ([Ambiente de um worktree](#ambiente-de-um-worktree)). Quem derruba é quem trabalha no checkout principal.

## Dados da demonstração da Library

1. Suba o Ágora com a Library: `NODE_ENV=development DEV_SIGN_IN=true bun run dev:library` ("Com a Library", acima), no lugar do terminal 1 da preparação acima.
2. No lugar do `demo:seed` do terminal 3, grave os dados com `DEV_SIGN_IN=true bun run demo:seed:library`, que termina com a linha `library demo data in place`; rodar de novo não duplica nada nem falha.
3. Ele grava os dados do `demo:seed` e a Room "Handbook questions", de Julia Reis, com Igor Santos e o Atlas; o resto do roteiro (conectar o Notion e o Drive, a Collection, o acesso de Julia e de Igor e o vínculo à Room) é feito na tela, como pede a #262. O seed não cria a Collection nem concede acesso: o vínculo só é aceito quando todos os membros da Room acessam a Collection (#301), e com o acesso só de Julia ele é recusado, porque Igor não a lê.

## Dados da demonstração das permissões

A demonstração do épico Permissões e gate (#313) roda onde rodou a da Library, depois do roteiro dela. No lugar do `demo:seed:library`, grave os dados com `DEV_SIGN_IN=true bun run demo:seed:permissions`, que termina com a linha `permissions demo data in place`; rodar de novo não duplica nada nem falha. Ele grava os dados do `demo:seed:library`, Bruno Martins no workspace Northwind e a Room "Sales desk", de Julia Reis, com Bruno, Helena Prado e o Atlas. As Collections, os acessos, o vínculo à Room e o acesso retirado são feitos na tela, como na jornada `e2e/permissoes-e-gate.spec.ts`, que percorre os seis passos (#312).

## Como testar

Os testes de integração usam Postgres e Valkey de verdade, os mesmos do `docker compose`. Um teste (`packages/domain/src/platform/redis.int.test.ts`) falha se o `TEST_REDIS_URL` apontar para um Redis. O setup cria um banco de teste por worker do Vitest a partir das migrations reais; o banco de desenvolvimento não é tocado. Os nomes dos bancos e o prefixo das chaves levam um id da execução, e cada execução apaga os seus bancos no fim: dois worktrees podem rodar a suíte ao mesmo tempo no mesmo Postgres e no mesmo Valkey. Os bancos de uma execução interrompida são apagados pela próxima do mesmo pacote.

```bash
bun run infra:up                                  # uma vez
bun run temporal:prepare                          # os binários do Temporal dos testes (os comandos de teste já o rodam)
bun run --filter @agora/api test src/routes/health.routes.int.test.ts   # um arquivo
bun run --filter @agora/api test                  # um pacote
bun run verify:changed                            # antes do PR: checks estáticos, typecheck de tudo e testes/passos afetados pelo diff
bun run verify                                    # CI completo no commit final: lint, fronteiras, código morto, padrões, glossário, skills, tipos, testes e build
bun run ci:local <PR>                             # CI local de um PR no commit exato: publica o status local-ci (reserva)
bun run publish:pr <branch> <descrição>           # caminho único de publicar: merge da development, PR, espera o Actions, merge e limpeza
bun run ci:nightly                                # a suíte inteira e o e2e na development, nesta máquina (quando o Actions não roda)
./scripts/smoke-images.sh [grupo]              # constrói as imagens e confere que sobem; um grupo só, como no CI
```

O `verify` roda os checks independentes e o typecheck em paralelo: metade dos núcleos disponíveis, arredondada para baixo, no mínimo um, ajustável por `VERIFY_CONCURRENCY=2 bun run verify`. Depois dos testes de scripts, os testes dos workspaces rodam em série por padrão para evitar timeouts com a máquina compartilhada sob carga; use `VERIFY_TEST_CONCURRENCY=2 bun run verify` para aumentar somente esse limite. As duas variáveis aceitam inteiros positivos. Os limites contam processos de passos; cada ferramenta mantém seus workers internos. Build e bundle esperam os testes. Cada passo mostra sua saída em um bloco e termina com `ok` ou `FAIL`, nome e duração em segundos; uma fase com falha impede as seguintes, após esperar todos os passos já iniciados da fase.

| Comando | O que faz |
| --- | --- |
| `bun run test:mutation:changed` | Testa mutações só nas linhas alteradas de fontes TypeScript contra `origin/development`; imprime arquivo, linha, resultado e seleção de testes, e falha com sobreviventes, sem cobertura, sem testes ou após 600 s. Usa testes alterados no pacote, ou os relacionados se não houver; roda no `verify` e na rodada noturna, não no CI local de cada PR (ADR-0114). `--base <ref>` muda a comparação, `--only <arquivo>` restringe a um arquivo e `--timeout-ms <n>` encurta o prazo. Restaura as fontes ao terminar; não edite o worktree durante a execução. [Decisão e limites](adr/0075-diff-mutation-testing.md). |
| `bun run lint` | Biome: lint e formatação, sem alterar arquivos; aviso também falha. `bun run format` corrige. |
| `bun run check:bundle` | Faz um build novo de produção da web e recusa carga inicial acima de 180 KB gzip, chunk acima de 500 KB minificados ou 180 KB gzip e React de desenvolvimento. Mostra o relatório de chunks; se exceder o teto, divida por rota e mova imports pesados para lazy. Os tetos estão em `apps/web/bundle-budget.json` (ADR-0074), com a exceção nomeada do chunk sob demanda `livekit-client` (560 KB minificados, só fora da carga inicial; #1215); `bun run check:bundle <diretório>` confere um build existente com `.vite/manifest.json`. Roda no `verify` e no CI. |
| `bun run check:deps` | Confere as dependências de cada pacote contra as fronteiras da arquitetura e se toda versão está no catálogo (`workspaces.catalog` do `package.json`), sempre como intervalo de versão (também em `overrides` e `resolutions`), e se nenhuma dependência pode rodar script de instalação (`trustedDependencies` vazio). |
| `bun run check:boundaries` | Confere que nenhum arquivo importa outro pacote por caminho relativo, a fronteira entre módulos de `packages/domain` e que um módulo importa, fora de `modules/`, só `platform/`, `ports/` e `deps.ts`. |
| `bun run check:unused` | knip: arquivos, exports e dependências sem uso. |
| `bun run check:patterns` | Acusa teste desligado (`it.todo`, `skipIf`, `runIf`, `fails`) e `catch` cujo corpo é só um comentário. |
| `bun run check:node` | Confere se o Node em uso é o do `.nvmrc`. Roda no começo do `bun run verify` e do `bun run dev`. |
| `bun run check:glossary` | Procura sinônimos que o glossário manda não usar e falha se achar algum. |
| `bun run check:skills` | Confere as skills de `.agents/skills/`: caractere Unicode invisível e byte NUL fora de imagem em todas; nas do Ágora, também comando executado ao carregar e versão móvel em `allowed-tools`. |
| `bun run check:agents` | Confere se o `AGENTS.md` da raiz cabe no limite de 100 linhas e 1.500 palavras. |
| `bun run check:tokens` | Até o check de paridade com o protótipo (#414, ADR-0065), confere se os tokens e as fontes de `apps/web/src/index.css` são as variáveis da biblioteca do pen.dev (`design/spike-pen/agora.lib.pen`), nos dois sentidos, inclusive a escala tipográfica, se o CSS tem um bloco só de valores e se algum componente da web (fora de `components/ui`) usa tamanho ou altura de linha literal (`text-[13px]`, `leading-[18px]`). |
| `bun run check:docs` | Confere os ponteiros de todo `AGENTS.md`, de `docs/` e das skills do Ágora (link relativo, `bun run <script>`, skill e ADR citados) e se o mapa de `docs/README.md`, o índice dos ADRs e o catálogo das skills batem com as pastas. |
| `bun run check:pr <arquivo>` | Confere, antes de abrir um pull request, a origem e o destino das branches, a descrição (modelo, `Testes alterados:`, `Dependência nova:`) e os commits, contra a `origin/development` (`--base origin/main` para uma promoção). |
| `bun run branches:prune` | Apaga as branches locais já mescladas em `development` e os worktrees cuja branch não existe mais no remoto. Nunca toca em `development` nem na `main`. `--dry-run` só mostra. |
| `bun run arch:validate` | Valida o modelo de arquitetura em LikeC4 (baixa o LikeC4 com `npx`). |
| `bun run core:schemas` | Gera de novo o JSON Schema do contrato do Core e, dele, o Zod de `packages/contracts/src/core.generated.ts`. Precisa do `cargo` (ou de `CARGO=<programa>` que faça o papel dele). |
| `bun run check:core-schemas` | Falha quando `rust/crates/core/src/contract.rs` ou `ids.rs` mudaram depois da última geração, ou quando o Zod gerado foi editado. Não precisa de Rust. |
| `bun run check:dust` | Confere o aviso de copyright e o commit de origem nos arquivos derivados da Dust, listados em `rust/dust-derived.txt` (Rust) e em `dust-derived.txt` (TypeScript), e o `LICENSE-DUST` de cada crate ou pacote. |
| `bun run check:fake-api-reads` | Confere que cada leitura `GET` do cliente tipado da web (`apps/web/src`) é roteirizada por uma API falsa das jornadas (`e2e/support/library-reflow-fixtures.ts`, `e2e/web-chunks.spec.ts`) ou está em `e2e/fake-api-reads.json`, a lista das leituras que nenhuma página dessas jornadas faz; recusa também uma entrada da lista que a web não lê mais ou que uma API falsa já roteiriza (#1430). Roda em todo pull request, porque o e2e não roda (ADR-0092). |
| `bun run test:scripts` | Testes dos scripts de `scripts/` e das peças de `e2e/support/` (o provedor de modelos simulado, o OAuth simulado e o controle dos processos), em `node:test`. |
| `bun run test:latency-startup` | A prova de que um sinal na subida do latency lab não deixa banco nem processo (`experiments/latency-lab/startup.test.mjs`). Fica fora do paralelismo do `test:scripts`: ao lado dele, a importação dos módulos disputava CPU e estourava os 60 s sob carga (#859). O CI local, o `verify`, o `verify:changed` e o job do `test:scripts` no Actions a rodam sozinha, logo depois dele (#1136). |
| `bun run temporal:prepare` | Baixa os binários do servidor de teste do Temporal (o de desenvolvimento e o de time-skipping) para `~/.cache/agora/temporal` quando faltam (#1139). O CI local o roda logo depois do install; o Actions, com cache, nos jobs que sobem o servidor; e os comandos de teste que sobem o servidor (`test` do run worker e dos Connectors, `test:latency-startup`, `test:e2e`) começam por ele. Os testes só rodam o binário preparado: sem ele, falham com o comando de preparo, sem baixar nada. |
| `bun run test:e2e` | As jornadas de ponta a ponta no navegador (`e2e/`, Playwright): os sete passos da demonstração, o provedor de modelos fora do ar, a pessoa de fora do workspace e os seis passos da demonstração da Library (#261), com a recusa do vínculo enquanto um membro da Room não acessa a Collection (#301), e os seis passos da demonstração das permissões (#312), que continua do estado deixado pela da Library, com o classificador respondido pelo mesmo provedor simulado. Sobe tudo sozinho, em bancos próprios, com o Temporal de teste, o run worker, o Core, o cofre e os Connectors de verdade, e o OAuth, o Notion e o Drive simulados (ADR-0041), e derruba no fim; precisa de `bun run infra:up`, do Docker (constrói o Core e o cofre e sobe um S3 do próprio teste) e, uma vez por máquina, do navegador: `npx playwright install --only-shell chromium`. Leva cerca de três minutos (a primeira vez, mais o build do Core e do cofre) e fica fora do `bun run verify`. |
| `bun run demo:seed` | Grava os dados fictícios da demonstração (workspace Northwind, três pessoas, o agent Atlas e uma Room com mensagens). Pede `DEV_SIGN_IN=true` e `NODE_ENV=development`; rodar de novo não muda nada. |
| `bun run demo:seed:library` | Grava os dados do `demo:seed` e a Room "Handbook questions" da demonstração da Library (#262), de Julia Reis, com Igor Santos e o Atlas. Pede `DEV_SIGN_IN=true` e `NODE_ENV=development`; rodar de novo não muda nada. |
| `bun run demo:seed:permissions` | Grava os dados do `demo:seed:library`, Bruno Martins e a Room "Sales desk" da demonstração das permissões (#313), de Julia Reis, com Bruno, Helena Prado e o Atlas. Pede `DEV_SIGN_IN=true` e `NODE_ENV=development`; rodar de novo não muda nada. |
| `bun run demo:seed:actions` | Grava os dados do `demo:seed`, Ana Souza e Bruno Martins, a Collection vazia Delivery com acesso para ambos e a Room "Action desk", de Ana, com Bruno, Atlas, Analista e Redator (#393). O Owner fica como leitor. A Tool é criada pela jornada. Pede `DEV_SIGN_IN=true` e `NODE_ENV=development`; rodar de novo não muda nada. |
| `bun run demo:model` | Provedor de modelos simulado da demonstração, que fala a API da OpenAI e responde sempre o mesmo texto depois de `DEMO_MODEL_DELAY_MS`. |
| `node scripts/figma-comments.mjs list <file-key> <section.json>` | Lista, em JSON, os threads abertos de comentário do Figma na seção descrita pelo recorte, com as respostas. Lê o token de `~/.config/agora/figma-token` (ou do arquivo em `FIGMA_TOKEN_FILE`) e nunca o imprime. Como montar o recorte está em [`docs/DESIGN.md`](DESIGN.md). |
| `node scripts/figma-comments.mjs reply <file-key> <section.json> <root-comment-id> <message.txt>` | Responde a um thread aberto da mesma seção com o texto do arquivo. Recusa comentário de outra seção, resposta, thread resolvido e texto vazio, e nunca repete um POST que falhou. |
| `bun run typecheck` | `bun check` em todos os pacotes e em `tests` e `e2e` (ADR-0019). A web compila contra o tipo das rotas da API. |
| `bun run test` | `bun run test:scripts`, `bun run test:latency-startup` e depois o Vitest em todos os pacotes, um por vez. |
| `bun run build` | Bundle da API (`apps/api/dist`), do run worker com os workflows pré-empacotados (`apps/run-worker/dist`) e build da web (`apps/web/dist`). |
| `bun run db:generate` | Gera o SQL de uma migration a partir do esquema Drizzle. |
| `bun run db:migrate` | Aplica as migrations pendentes no banco da API. |
| `bun run --filter @agora/api signup-invites invite <email> [--days N]` | Emite um convite de cadastro (ADR-0127): o endereço passa a poder criar um workspace por N dias (14 por padrão); de novo, renova. `revoke <email>` retira o pendente, `list` mostra os convites e o estado de cada um, `waitlist` mostra a lista de espera. Lê a configuração da API (`.env`). Em produção: `railway ssh --service api` e `node dist/signup-invites.mjs …`. Os endereços aparecem só no terminal. |
| `bun run ops:feature on <workspace_…> <feature>` | Liga uma feature da lista fechada para um workspace, sem deploy (ADR-0132); hoje só `subscription_models`. `off <workspace_…> <feature>` desliga, `list <workspace_…>` mostra as ligadas. Repetir não muda nada. Lê a configuração da API (`.env`) e registra a mudança no log, com o workspace e a feature. Em produção: `railway ssh --service api` e `node dist/workspace-features.mjs …`. |
| `bun run ops:credits grant <workspace_…> <créditos> --kind <kind> --by <apelido>` | Concede créditos a um workspace (ADR-0146): `--kind` é `plan_monthly`, `promotional` ou `top_up`; `--expires <AAAA-MM-DD>` dá a validade (sem ela, não vence) e `--reason` o motivo. `adjust <workspace_…> <±créditos> --by <apelido> --reason <texto>` corrige o saldo (para baixo, nunca abaixo de zero); `list <workspace_…>` mostra o saldo e as concessões na ordem de consumo. Até três casas decimais. `--by` é um apelido do operador, nunca e-mail, e fica gravado no razão. Em produção: `railway ssh --service api` e `node dist/credits.mjs …`. |
| `bun run ops:usage <workspace_…> [desde]` | O "Run típico" de um workspace pelos eventos de uso (#1321, ADR-0148): por modelo, os Runs, as chamadas, as chamadas de uso desconhecido e a média por chamada de entrada, cache lido, cache escrito, saída e raciocínio, desde a data ISO dada (30 dias por padrão). Só contagens. Lê a configuração da API (`.env`). Em staging: `railway ssh --service api` e `node dist/usage-profile.mjs …`. |
| `bun run ops:plan set <workspace_…> <plano> --by <apelido>` | Põe o workspace num plano do catálogo (ADR-0149: `trial`, `starter`, `growth`, `scale`, `enterprise`, `internal`) e concede os créditos do ciclo, uma vez: repetir não concede de novo, e o mesmo plano depois do fim do ciclo começa o seguinte. `show <workspace_…>` mostra o plano, o ciclo, os limites e cada mudança, com quem a fez. Sem plano definido, o workspace fica no interno, sem limite. `--by` é um apelido do operador, nunca e-mail. Em produção: `railway ssh --service api` e `node dist/plan.mjs …`. |
| `bun run ops:top-up show <workspace_…>` | A recarga automática de um workspace (ADR-0161): a regra, a cobrança em aberto (referência, estado, tentativas) e o que foi pago no mês. `settle <workspace_…> --by <apelido> [--confirmed-no-invoice]` acerta a cobrança abandonada, que trava a recarga, pela fatura dela na Stripe: paga concede, aberta é anulada, rascunho é apagado; sem fatura na busca, nada muda, salvo com `--confirmed-no-invoice` (depois de conferir no painel da Stripe) e uma hora desde a última tentativa. Grava quem acertou. Só chave de teste. |
| `bun run --filter @agora/api reconcile:room-access` | Suspende, em todo workspace, o membro ativo de uma Room a quem falta acesso a uma Collection do requisito de entrada dela, com `member.suspended` gravado pelo sistema: arruma os dados de antes da suspensão (#304, ADR-0054). Lê a configuração da API (`.env`); termina com a linha `room access reconciliation finished` e quantos suspendeu. Rodar de novo não suspende ninguém. |
| `bun run library:retire-room-collections` | Retira, em todo workspace, as Collections que admins vincularam a Rooms antes de o conhecimento ir para os agents (#758, ADR-0082): grava, uma vez por vínculo, `collection.removed` pelo sistema com `reason: "knowledge_moved_to_agents"`, que a linha do tempo não mostra; não suspende ninguém e não apaga histórico. Lê a configuração da API (`.env`); termina com a linha `room collections retirement finished` e quantos retirou (`removed`). Rodar de novo retira zero. Em staging e produção: `railway ssh --service api` e `node dist/retire-room-collections.mjs`. |

A validação de autor, o CI local, a rodada noturna e os workflows suspensos estão nas seções acima, de [Validação do diff](#validação-do-diff) a [GitHub Actions](#github-actions). O [formato do pull request](REVIEW.md#formato-do-pull-request) e o [ADR-0015](adr/0015-padroes-de-codigo-e-verificacoes.md) descrevem os checks e seus limites.

## Quem importa quem

- `contracts` só importa `zod`.
- `domain` importa `contracts`, Drizzle, `pg` e o cliente Redis. Não importa Hono nem os apps.
- `api` importa a API pública de `domain`, `contracts` e Hono. Não fala com o banco direto.
- `web` importa `contracts` e o tipo das rotas da API (`import type` de `@agora/api/client`), e chama a API com o cliente tipado do Hono, sem geração de código. Mudar um formato em `contracts` quebra a checagem de tipos dos dois lados até os dois serem ajustados.

O Biome (`noRestrictedImports`) e o `bun run check:deps` barram o que sai disso.

## Stack

| Tema | Escolha | Motivo |
| --- | --- | --- |
| Runtime | Node.js 24 | É o que o SDK do Temporal para TypeScript suporta oficialmente; o worker de execução vai rodar nele. |
| Framework da API | Hono, sobre o adaptador para Node | API separada da web, leve, com rotas tipadas reaproveitadas pelo cliente. |
| Contratos e validação | Zod no pacote compartilhado + cliente tipado do Hono | Um formato só para validar na API e tipar na web; a documentação OpenAPI sai dos mesmos formatos. |
| Acesso ao Postgres | Drizzle, com o driver `pg` | Consultas tipadas próximas do SQL; o log das Rooms precisa de transações e locks escritos à mão. |
| Bancos | Um por serviço, no mesmo servidor no início | Isola os dados de cada serviço sem dobrar a operação. |
| Repositório | Um só: workspaces do Bun + workspace Cargo | Uma mudança que toca web e API é um único pull request. |
| Instalação e bundle | Bun, com o Node como runtime | Entra no ecossistema do Bun onde o risco é baixo; o runtime do Bun ainda não serve ao worker do Temporal nem à telemetria. |
| Testes | Vitest, com Postgres e Valkey reais em contêiner | Banco simulado não detecta erros de lock e de concorrência. |
| Lint e formatação | Biome | Rápido e aceita regras próprias do projeto. |
| Hospedagem | Adiada | Depende de créditos; nada no código pode amarrar a uma nuvem. |

Versões em uso: TypeScript 7, Hono 4, Zod 4, Vitest 5, Biome 2, React 19, Vite 8, Tailwind 4, Postgres 18 e Valkey 9.1 (imagem `valkey/valkey:9.1-alpine`; o patch acompanha as correções de segurança). O Drizzle está na 0.45 (com Drizzle Kit 0.31), a última versão estável: a 1.0 ainda é pré-lançamento (`rc`) e fica para quando sair.

Os pacotes TypeScript não têm passo de compilação entre si: cada um exporta os arquivos `.ts`, e o Node 24 os executa direto. Só a imagem da API usa um bundle.

## Um banco por serviço

Cada serviço é dono do seu banco Postgres e o conhece por uma variável de ambiente própria. Nenhum serviço lê ou grava nas tabelas de outro: eles conversam por HTTP.

- Hoje só existe o banco da API, `agora_api`, no endereço da variável `API_DATABASE_URL`.
- No início todos os bancos ficam no mesmo servidor Postgres. Separar depois é trocar o endereço na variável, sem mudar código.
- Localmente, o servidor do `compose.yaml` já nasce com o banco da API criado (`docker/postgres/init/01-create-databases.sql`). Um serviço novo ganha ali o seu banco e, no `.env.example`, a sua variável (por exemplo `CONNECTORS_DATABASE_URL`).
- O Postgres do `compose.yaml` e do CI é a imagem `pgvector/pgvector` (o Postgres oficial com a extensão), porque o Core guarda os vetores no próprio banco ([ADR-0128](adr/0128-busca-vetorial-do-core-em-pgvector.md)). A imagem é Debian, e a anterior era Alpine: um volume local criado antes dela ordena texto de outro jeito. Uma vez, depois de `bun run infra:up`, rode `docker compose exec postgres reindexdb --all -U agora` (num worktree com a infraestrutura compartilhada, quem roda é o checkout principal).
- O Valkey guarda só estado efêmero (presença, "digitando", distribuição de eventos entre instâncias). A fonte da verdade é o Postgres.

## Migrations

O esquema é descrito em Drizzle, nos arquivos `<módulo>.schema.ts` de `packages/domain`, reunidos em `packages/domain/src/schema.ts`. `bun run db:generate` gera o SQL em `packages/domain/migrations/`; alguém lê o SQL, e é o arquivo revisado que vale.

`bun run db:migrate` aplica os arquivos pendentes na ordem do nome, um arquivo por transação, e registra cada um na tabela de controle `agora_migrations`. Rodar de novo não faz nada. Um arquivo já aplicado não pode ser editado: o comando compara o conteúdo e recusa. Um arquivo que precisa rodar fora de transação (`CREATE INDEX CONCURRENTLY`) começa com a linha `-- agora:no-transaction`. Se o banco da URL não existir, o comando sai com código 1 e diz o nome dele, sem criar nada: em produção, um nome digitado errado em `API_DATABASE_URL` criaria um banco vazio e a API subiria sem dado nenhum. Só com `--create-database` o comando cria o banco que falta, e só o `bun run dev` passa essa opção, para o volume antigo em que o init do `compose.yaml` não rodou (`bun run db:migrate --create-database` faz o mesmo à mão). Várias execuções simultâneas com a opção não se atrapalham: o banco é criado uma vez e as migrations aplicadas uma vez.

O comando recusa, sem aplicar nada, sai com código 1 e registra `migrations refused to run` com o arquivo e o que fazer, quando a pasta e a tabela de controle não combinam:

- **Arquivo pendente com nome anterior ao último aplicado.** Acontece quando dois pull requests criam migrations ao mesmo tempo e o de número menor entra depois. O arquivo novo tem de ficar depois do último aplicado: gere-o de novo sobre a `development` atualizada, como em [Número repetido de migration ou de ADR](#número-repetido-de-migration-ou-de-adr), porque a pasta `meta` sai do gerador, nunca da mão.
- **Arquivo aplicado que sumiu da pasta.** Uma migration aplicada nunca é apagada; restaure o arquivo.
- **Pasta sem nenhum `.sql`, ou que não existe.** Quase sempre um `MIGRATIONS_DIR` errado; a mensagem diz o caminho procurado.
- **Arquivo aplicado que foi editado.** Crie um arquivo novo em vez de mudar o antigo.

O checksum é calculado sobre os bytes do arquivo, e o `.gitattributes` mantém todo `.sql` com fim de linha LF em qualquer checkout: um arquivo convertido para CRLF pareceria editado e seria recusado.

**Arquivo sem transação.** O marcador `-- agora:no-transaction` só vale na primeira linha (antes dele, só linhas em branco); em outra linha ele é um comentário comum, e o arquivo roda numa transação (um `CREATE INDEX CONCURRENTLY` falha com o erro do Postgres). Um arquivo com o marcador leva um único comando: sem transação, se o segundo comando falhar, o primeiro fica aplicado e o arquivo não é registrado, e a próxima execução falha com "already exists". Se isso acontecer, desfaça à mão o que o arquivo chegou a aplicar (um índice `CONCURRENTLY` que falhou fica inválido: `DROP INDEX CONCURRENTLY` nele) e rode o comando de novo.

A migration inicial é vazia de domínio: depois dela só existe a tabela de controle.

## Configuração

Toda a configuração chega por variáveis de ambiente; o `.env` é só uma conveniência local e não é versionado. O `.env.example` lista todas, com valores que só servem para o `compose.yaml` local.

| Variável | Quem usa | Obrigatória | Para quê |
| --- | --- | --- | --- |
| `API_DATABASE_URL` | API e run worker | sim | Endereço do banco da API, que o run worker divide com ela pelo domínio ([ADR-0004](adr/0004-um-banco-por-servico.md)). O banco precisa existir: as migrations não o criam, salvo no `bun run dev`. |
| `MIGRATIONS_DIR` | comando de migrations da API | não (`packages/domain/migrations`) | Pasta com os arquivos `.sql`. Só a imagem a define (`/app/migrations`), porque lá as migrations não ficam ao lado do código. Uma pasta sem `.sql` faz o comando sair com código 1. |
| `REDIS_URL` | API e run worker | sim | Endereço do Valkey (o esquema da URL continua `redis://`). |
| `PORT` | API | não (3000) | Porta HTTP. |
| `HOST` | API | não (`::`) | Endereço IP em que a API escuta; `::` aceita IPv6 e IPv4. |
| `SHUTDOWN_TIMEOUT_MS` | API | não (10000) | Prazo único, em ms, para encerrar HTTP, Postgres e Valkey. Inteiro de 1 a 2.147.483.647. |
| `OWNER_OPENING_WINDOW_MS` | API | não (1800000) | Janela, em ms, em que uma nova leitura de uma Room por um Owner que não é membro dela não grava outra abertura no log de auditoria (#21): reconexões, recargas e páginas do histórico. Inteiro de 1 em diante. |
| `MESSAGE_MAX_AGENTS`, `AGENT_MAX_QUEUED_RUNS` | API | não (3, 5) | Quantos agents uma mensagem chama e quantos pedidos esperam por agent numa Room; passou um deles, a mensagem é recusada inteira com `too_many_agents` ou `agent_queue_full` ([ADR-0066](adr/0066-agenda-da-room-um-run-por-agent-tetos-na-transacao-da-mensagem.md)). |
| `LOG_LEVEL` | API e run worker | não (`info`) | `debug`, `info`, `warn` ou `error`. |
| `BETTER_AUTH_URL` | API | sim | As rotas do login como o navegador e os provedores as veem: a origem da web mais `/api/auth` ([ADR-0020](adr/0020-better-auth-no-lugar-do-workos.md)). |
| `BETTER_AUTH_SECRET` | API | sim | Assina os cookies de sessão e cifra os tokens dos provedores; ao menos 32 caracteres (`openssl rand -base64 32`). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | API | sim | Cliente OAuth do Google; o endereço de retorno é `<BETTER_AUTH_URL>/callback/google`. |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | API | sim | Cliente OAuth da Microsoft (Entra); o endereço de retorno é `<BETTER_AUTH_URL>/callback/microsoft`. |
| `SIGN_UP` | API, run worker | no run worker com `NODE_ENV=production` (o padrão da imagem), sim: sem ela ele não sobe (#1436); nos demais casos, não (`invite`) | Quem cria um workspace ([ADR-0127](adr/0127-cadastro-por-convite-emitido-pelo-operador.md)): `invite`, só quem tem um convite de cadastro (`bun run --filter @agora/api signup-invites invite <email>`); `open`, qualquer pessoa que entrou e confirmou o endereço, um Trial por caixa de e-mail ([ADR-0173](adr/0173-cadastro-aberto-com-um-trial-por-caixa-de-email.md)). Outros valores impedem a partida. Com `open`, a API e o run worker só sobem com `BILLING_ENFORCEMENT=on`; o run worker lê esta variável só para essa recusa e, com `NODE_ENV=production`, não sobe sem ela. A recusa vale em cada processo, não entre eles: um worker com `invite`/`off` ao lado de uma API `open`/`on` sobe (risco aceito no ADR-0173, perda limitada a um Run); por isso, no Railway, as duas variáveis são compartilhadas pelos dois serviços. **Para testar o cadastro aberto no staging, ligue os dois (`SIGN_UP=open` e `BILLING_ENFORCEMENT=on`) na API e no run worker**; produção também, antes de abrir. |
| `SIGN_UP_DAILY_LIMIT_PER_IP` | API | não (5) | Com `SIGN_UP=open`, quantos workspaces um endereço de rede (`X-Real-IP`, do nginx) tenta criar por dia (ADR-0173); passar responde 429. Atrás do Cloudflare e do Railway o nginx vê o endereço do proxy, e todos dividem esta cota até a #1425. |
| `SIGN_UP_DAILY_LIMIT` | API | não (200) | Com `SIGN_UP=open`, o orçamento diário de Trials novos, somando todos os endereços (ADR-0173), contado no banco pelos Trials concedidos nas últimas 24 horas; passar responde 429. |
| `NODE_ENV` | API | não (`production`) | `development`, `test` ou `production`. Outros valores impedem a partida. O `.env.example` traz `development`, para a máquina local subir sem a chave do Resend. |
| `LOG_ERROR_STACK_FULL` | API | não (`false`) | `true` inclui a mensagem na pilha de erro, só com `NODE_ENV=development` explícito. Fora dele, a API recusa a opção. |
| `DEV_SIGN_IN` | API | não (`false`) | `true` liga a entrada sem OAuth, como uma pessoa de exemplo, só com `NODE_ENV=development` explícito. Fora dele, a API recusa subir (ADR-0027). |
| `DEV_RUN_WORKER` | `bun run dev` | não (`true`) | `false` deixa o run worker de fora do `bun run dev`, para rodá-lo num terminal próprio e reiniciá-lo sozinho, como no passo 5 da demonstração. |
| `DEMO_MODEL_PORT`, `DEMO_MODEL_DELAY_MS` | `bun run demo:model` | não (4010, 15000) | Porta do provedor de modelos simulado e quanto ele espera, em ms, antes de responder. |
| `TEMPORAL_ADDRESS` | API, run worker e Connectors | não (`localhost:7233`) | `host:porta` do Temporal: o servidor de desenvolvimento do `compose.yaml` ou o do Temporal Cloud ([ADR-0021](adr/0021-railway-production-hosting.md)). |
| `TEMPORAL_NAMESPACE` | API, run worker e Connectors | não (`default`) | Namespace do Temporal. |
| `TEMPORAL_API_KEY` | API, run worker e Connectors | no Temporal Cloud, sim | Chave de API do Temporal Cloud; liga o TLS. Vazia, a conexão é sem TLS (só o servidor de desenvolvimento). |
| `OPENAI_API_KEY` | run worker | sim | Chave do provedor de modelos. Os testes simulam o provedor e não usam chave. |
| `OPENAI_BASE_URL` | run worker | não | Um endereço que fala a API da OpenAI no lugar dela; o teste da imagem aponta para um provedor simulado. |
| `OPENAI_MODELS` | API | não | Modelos da OpenAI que a `OPENAI_API_KEY` do run worker pode chamar, separados por vírgula (`gpt-6-luna`, `gpt-6-sol`). O editor de agent oferece só esses (#646); um id fora do catálogo impede a partida. Vazia, o catálogo inteiro. Com o gateway de LLM, não vale: o catálogo é o que o gateway tem. |
| `LLM_GATEWAY_URL`, `LLM_GATEWAY_API_KEY` | API e run worker | não | O gateway de LLM ([ADR-0141](adr/0141-gateway-de-llm-auto-hospedado.md)) e a chave do Ágora nele, as duas ou nenhuma. Com elas, o catálogo é o que o gateway tem (OpenAI 6+, Anthropic, DeepSeek) e os Runs por chave de API passam por ele; sem elas, OpenAI direta com `OPENAI_API_KEY`. |
| `SUBSCRIPTION_PROVIDERS` | API | não | Providers de assinatura ligados no catálogo, separados por vírgula (`openai-codex`, `anthropic`). Só flags, sem tokens ([`docs/subscription-models.md`](subscription-models.md), ADR-0076). Vazia, o catálogo é o de API. |
| `CODEX_OAUTH_CREDENTIAL`, `ANTHROPIC_OAUTH_CREDENTIAL` | run worker | não | Semente OAuth de cada assinatura, o objeto JSON do login do pi. Depois da primeira renovação, vale o arquivo em `SUBSCRIPTION_CREDENTIALS_DIR`. Vazia, o modelo daquele provider não roda. |
| `SUBSCRIPTION_WORKSPACE_IDS` | API e run worker | com assinatura, sim | UUIDs dos workspaces internos que veem e usam os modelos de assinatura, sem o prefixo `workspace_`, separados por vírgula. Tem de ser igual nos dois serviços. |
| `SUBSCRIPTION_CREDENTIALS_DIR` | run worker | com assinatura, sim | Diretório privado num volume persistente onde ficam os tokens renovados. Uma réplica só do run worker. |
| `OUTPUT_CHECKER_MODEL` | run worker | não | Modelo da OpenAI do Output Checker, que pontua em sombra cada resposta postada com fontes e grava o veredito no log de auditoria, sem segurar nada (#302, ADR-0057). Vazio, ele fica desligado e nada é chamado. `bun run --cwd apps/run-worker output-checker:try` pontua três respostas de exemplo contra a OpenAI de verdade. |
| `OUTPUT_CHECKER_TIMEOUT_MS` | run worker | não (8000) | Tempo máximo de uma chamada do Output Checker; passado, ela é abortada e, na segunda tentativa, gravada como `output_check.failed` com `timeout`. No máximo 9000, abaixo dos 10 s do passo. |
| `RUN_HEARTBEAT_INTERVAL_MS`, `RUN_HEARTBEAT_TIMEOUT_MS`, `RUN_MAX_HEARTBEAT_THROTTLE_MS` | run worker | não (2000, 30000, 2000) | Heartbeat da activity do modelo. O cancelamento só chega numa resposta de heartbeat: o tempo de parada é de até o maior dos dois intervalos (#18). |
| `RUN_MODEL_TIMEOUT_MS`, `RUN_MODEL_MAX_ATTEMPTS`, `RUN_MODEL_RETRY_INITIAL_MS` | run worker | não (1200000, 4, 2000) | Tempo máximo de uma tentativa da activity do modelo, número máximo de tentativas e a primeira espera entre elas, que dobra a cada nova tentativa (#20). O tempo da tentativa tem de ser maior que `RUN_WAIT_MAX_MS`, porque a espera por outro run acontece dentro dela (#385). |
| `RUN_STREAM_IDLE_TIMEOUT_MS` | run worker | não (60000) | Tempo máximo sem nenhum evento do stream do modelo; passado, a chamada é abortada e a tentativa é repetida. Esgotadas as tentativas, o run termina em `failed` com motivo `timeout` (#37). Valor de partida, a calibrar: modelos de raciocínio ficam muito tempo sem escrever. |
| `RUN_MAX_STEPS`, `RUN_MAX_ACTIVE_MS`, `RUN_MAX_COST_USD` | run worker | não (64, 1800000, 5) | Limites de um run: chamadas ao modelo, tempo de trabalho ativo e custo em US$. Atingido um, o run para sem postar e termina em `limit_reached` (ADR-0036). |
| `RUN_PERMISSIONS_MAX_REDOS` | run worker | não (2) | Quantas vezes um run gera de novo a resposta quando as permissões da Room mudaram enquanto ele trabalhava, dentro dos mesmos limites. Esgotadas, o run termina em `failed` com motivo `permissions_changed` (#305). |
| `ROOM_MAX_ACTIVE_RUNS` | run worker | não (3) | Quantos runs trabalham ao mesmo tempo numa Room; o próximo espera na agenda da Room. Quem aguarda aprovação não conta ([ADR-0066](adr/0066-agenda-da-room-um-run-por-agent-tetos-na-transacao-da-mensagem.md)). |
| `ROOM_SCHEDULE_CHECK_INTERVAL_MS` | run worker | não (60000) | De quanto em quanto tempo a agenda da Room pergunta aos runs que ela não acompanha mais (iniciados antes de ela continuar como nova) se ainda estão abertos, enquanto houver um deles ativo; o que terminou à força libera o lugar ([ADR-0066](adr/0066-agenda-da-room-um-run-por-agent-tetos-na-transacao-da-mensagem.md)). |
| `RUN_WAIT_POLL_MS`, `RUN_WAIT_MAX_MS` | run worker | não (2000, 600000) | De quanto em quanto tempo um run que espera por outro (`wait_for_run`) relê se ele terminou, e por quanto tempo no máximo; passado o máximo, o run segue sem o outro ([ADR-0068](adr/0068-quadro-de-atividade-no-contexto-e-espera-por-run-pedido-antes.md)). |
| `RUN_DAILY_COST_ALERT_USD` | run worker | não (20) | Limiar, em US$, do custo de um dia (UTC) dos runs de um workspace. Passado, o worker registra o alerta `workspace daily run cost above threshold`, uma vez por dia e workspace (#22). |
| `RUN_MAX_DURATION_MS` | run worker | não (2700000) | Rede de segurança do tempo total do run, maior que `RUN_MAX_ACTIVE_MS` (o worker recusa subir se não for); vencida, o run termina em `failed` com motivo `timeout`. |
| `RUN_CONTEXT_TOKENS` | run worker | não (10000) | Limite da faixa C, a conversa, em tokens estimados (4 caracteres por token), limitado a 10 mil. Independe do catálogo do modelo. Entram as mensagens mais recentes que couberem; o pedido vai mesmo sozinho acima do limite. |
| `RUN_CONTEXT_MAX_TOKENS` | run worker | não (32000) | Teto total de texto do prompt, configurável até 64 mil (#1028). A fixa tem alvo de 8 mil, B snapshot reserva 3,5 mil (prontuário e resumo da Room, #987), C conversa até 10 mil, D contexto por run tem alvo de 6 mil. Instruções, Skills, definições de tools e D contam antes de C; A e D ficam inteiras acima dos alvos e reduzem C; a escolha de C reserva sempre 6 mil para D, crescendo somente quando D ultrapassa o alvo. O pedido é preservado mesmo acima do teto. Imagens e resultados do laço de tools ficam fora da estimativa. |
| `MEMORY_MAINTENANCE_MODEL` | run worker | não (`gpt-6-luna`) | Modelo do extrator e do verificador do mantenedor da memória da Room (#1039, ADR-0116). O resumo do ponto de checagem ainda usa `gpt-6-luna` fixo. O modelo precisa estar disponível pela chave comercial ou pela assinatura do workspace e ter preço em `model-prices.ts`, senão o worker recusa subir (#1313). |
| `BILLING_MULTIPLIER` | run worker, API | não (3) | Quantas vezes o custo de um uso para o Ágora ele é cobrado, de 1 a 10 (#1313, decisão do fundador de 2026-11-24, revista em 90 dias). Cada evento de uso grava o multiplicador em vigor, e o débito usa o do evento (ADR-0151). |
| `BILLING_ENFORCEMENT` | API, run worker | não (`off`) | `on`: um Run de workspace com plano próprio é recusado na admissão ou para antes da chamada seguinte quando os créditos acabam (ADR-0151). `off`: todo uso é debitado em sombra (`usage_debit`) e nada é recusado. Ligar no staging é decisão do fundador. |
| `BILLING_RUN_RESERVE_CREDITS` | API, run worker | não (5) | Créditos que um Run reserva da admissão ao fim, com `BILLING_ENFORCEMENT=on` (ADR-0151); de 1 a 1.000. |
| `BILLING_WORKSPACE_MAX_WORKING_RUNS` | run worker | não (5) | Quantos Runs de um workspace com plano próprio trabalham ao mesmo tempo, com `BILLING_ENFORCEMENT=on`; os outros esperam na fila (ADR-0164); de 1 a 100. |
| `BILLING_VELOCITY_POOL_PERCENT` | run worker | não (20) | A parcela do pool do ciclo, em porcentagem, que um workspace com `BILLING_ENFORCEMENT=on` gasta em uma hora antes de as Routines pausarem até um Owner liberar (ADR-0165); de 1 a 100. |
| `BILLING_CALL_IDLE_MINUTES` | API | não (10) | Quantos minutos uma call dentro da Room mantém os agents sem ninguém falando, com `BILLING_ENFORCEMENT=on`; depois eles saem e a Room diz o motivo (ADR-0165); de 1 a 180. |
| `BILLING_MULTIPLIER_TEXT`, `BILLING_MULTIPLIER_VOICE`, `BILLING_MULTIPLIER_MEETING` | run worker, API | não (o de `BILLING_MULTIPLIER`) | Sobrescrita do multiplicador por tipo de uso: texto (modelos), voz (call) e reunião externa, de 1 a 10 (#1313). Na API, o de texto estima os Runs anteriores aos eventos de uso em Usage (ADR-0156). |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | API; a chave secreta também no run-worker, que cobra a recarga automática (ADR-0161) | não | A chave secreta da Stripe e o segredo que assina os webhooks (`stripe listen --forward-to localhost:<porta da API>/internal/payments/webhooks --events checkout.session.completed,invoice.paid,invoice.payment_failed,customer.subscription.deleted` o imprime; o `--events` com os quatro eventos que a API trata é necessário, achado da prova da Stripe no #1379), para cobrar os planos pagos (ADR-0150). Só de teste nesta fatia; nunca em log, commit ou mensagem. Sem elas o checkout e o webhook respondem 404. |
| `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_SCALE` | API | com a Stripe | O preço mensal (`price_…`) de cada plano pago, que `bun run ops:payments prices` cria ou acha e imprime (ADR-0150). As cinco variáveis da Stripe vão juntas, ou nenhuma. |
| `BILLING_GRACE_DAYS` | run worker | não (7) | Os dias que um plano fica em `past_due` depois de um pagamento que falhou antes de a varredura horária levá-lo a `held` (ADR-0152). De 0 a 90. |
| `RUN_MAX_OUTPUT_TOKENS` | run worker | não (sem teto) | Quantos tokens cada chamada de um run ao modelo pode escrever; sem valor, o limite do próprio modelo (#984). |
| `RUN_SEARCH_TOP_K_BY_MODEL` | run worker | não (32 para cada modelo do catálogo, oferecido ou por assinatura; a lista está em `apps/run-worker/src/config.ts`) | Quantos trechos cada busca do agent pede ao Core, por modelo, em pares `modelo=k` separados por vírgula, `k` de 1 a 100 ([ADR-0048](adr/0048-busca-do-agent-por-tool-com-refs-do-servidor-e-citacoes-no-message-posted.md)). Definida, substitui a lista inteira. |
| `RUN_SEARCH_TOP_K` | run worker | não (16) | Quantos trechos pede a busca de um modelo que `RUN_SEARCH_TOP_K_BY_MODEL` não nomeia, de 1 a 100. |
| `RUN_STUCK_AFTER_MS`, `RUN_STUCK_CHECK_INTERVAL_MS` | run worker | não (600000, 60000) | Um run parado em `queued` ou `working` além desse tempo gera o aviso `run stuck`, uma vez por run; a conferência roda a cada intervalo. |
| `RUN_ABANDONED_AFTER_MS` | run worker | não (604800000, 7 dias) | #1116: um run ainda em `working` esse tempo depois de começar termina `failed`, com `timeout`, antes de cada conferência de run parado; precisa ser maior que `RUN_MAX_DURATION_MS` mais `APPROVAL_TTL_MS`. |
| `RUN_RELAUNCH_AFTER_MS`, `RUN_RELAUNCH_CHECK_INTERVAL_MS` | run worker | não (5000, 5000) | Um run ainda `queued` além desse tempo e sem workflow no Temporal é lançado de novo (ADR-0034); a conferência roda a cada intervalo. |
| `CALL_GATEWAY_QUIET_AFTER_MS`, `CALL_GATEWAY_CHECK_INTERVAL_MS` | run worker | não (300000, 60000) | #1270: uma call em reunião externa cujo gateway não relata há esse tempo (contado do início da call, se nunca relatou) e cujo pedido já saiu da fila, vista assim em duas conferências com 30 s ou mais entre elas, é encerrada pelo sistema com `meeting_failed`, e a Room fica livre para outra call; a conferência roda a cada intervalo. O mínimo é 120000, acima da janela de relato do gateway (60 s), e o máximo 86400000, o tempo em que a fila guarda o último relato; o intervalo vai até 3600000. |
| `SHUTDOWN_GRACE_MS` | run worker | não (0) | Quanto o encerramento espera as activities em andamento; com 0, elas são canceladas e o Temporal as repete em outro worker. |
| `RESEND_API_KEY` | API, Run Worker | na API, em produção, sim | Chave do Resend que envia o convite e o link de entrada por email (#134) e, no Run Worker, os avisos de créditos (#1351, ADR-0160). Sem ela, fora de produção, o email não sai: a API registra no log que não enviou, e o convite devolve o link para copiar. Com `NODE_ENV=production` (o padrão), a API recusa subir sem ela; o Run Worker sobe e só registra os avisos no log. Nunca vai para o log. |
| `RESEND_FROM` | API, Run Worker | com `RESEND_API_KEY`, sim | Remetente, `Nome <endereço>` ou só o endereço, num domínio verificado no Resend: `Ágora <no-reply@tryagora.ai>`. |
| `FEEDBACK_EMAIL_TO` | API | não | #1232: endereço do time do Ágora que recebe o feedback mandado pelo menu de perfil, pelo Resend. Sem ele, "Send feedback" não aparece e `/feedback` responde 404. O texto do feedback nunca vai para o log. |
| `APP_VERSION` | web (build) | não | #1232: versão da web escrita no bundle e em cada feedback; na imagem, argumento de build (sem ele, o `RAILWAY_GIT_COMMIT_SHA` curto; sem os dois, `development`). |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | API e Run Worker | não | Par VAPID, em base64url, das notificações do navegador (ADR-0124); os dois serviços usam o mesmo par. Vazios com `NODE_ENV=development`, um par fixo é derivado, igual nos dois processos; fora de desenvolvimento, sem eles nenhuma notificação sai e a web não oferece a opção. Gere com `bunx web-push generate-vapid-keys`. A chave privada nunca vai para o log nem para a web. |
| `VAPID_SUBJECT` | API e Run Worker | não | Contato que os serviços de push veem, `mailto:` ou `https:`; padrão `mailto:support@agora.localhost`. |
| `API_ORIGIN` | web | na imagem, sim | Para onde `/api` é encaminhado. |
| `NGINX_RESOLVER` | web | na imagem, sim | Servidor DNS com que o nginx resolve `API_ORIGIN` de novo a cada 10 s, para achar a API depois de um redeploy: `127.0.0.11` numa rede do Docker. |
| `LIBRARY_UPLOAD_MAX_BYTES` | web | não (52428800) | O mesmo valor dado à API. O nginx aceita no envio de arquivo à Library (`/api/library/files`) esse tamanho mais 64 KiB do formulário e recusa o resto com 413 `payload_too_large`, antes da API; as outras rotas ficam no 1 MB do nginx. A web recusa subir com um valor que não seja um número de bytes. |
| `ATTACHMENT_IMAGE_ORIGIN` | web | não (nenhuma) | Origem do storage dos anexos, a que as URLs assinadas apontam: uma só, sem curinga nem caminho (`https://storage.example.com`). Entra só no `img-src` da CSP, para a miniatura de uma imagem aparecer; sem ela, a imagem vira cartão de arquivo. Com outro valor, a web não sobe. |
| `CALL_MEDIA_URL` | web | não (nenhuma) | O endereço do servidor de mídia das calls, o mesmo `LIVEKIT_URL` da API (`wss://projeto.livekit.cloud`). Entra só no `connect-src` da CSP, como `wss://` e `https://` do mesmo host, para o navegador abrir o áudio da call ([ADR-0138](adr/0138-call-interna-na-room-por-livekit.md), #1215). Sem ela, a Room mostra a call, mas o navegador não conecta ao áudio. O failover do LiveKit Cloud para o host de outra região fica de fora, porque pediria curinga. Com outro valor, a web não sobe. |
| `WEB_PORT` | web, em desenvolvimento | não (5173) | Porta do Vite. |
| `SUPPORT_EMAIL` | web, no build | não (`support@tryagora.ai`) | Endereço de suporte a que a regra de exclusão de dados em People leva ([`data-deletion.md`](data-deletion.md)). Entra no bundle no build: na imagem, é argumento de build (`--build-arg SUPPORT_EMAIL=…`), não variável de execução. |
| `CORE_URL`, `CORE_API_TOKEN` | API | não; os dois juntos | Endereço interno do Core e o token `api` de `CORE_CALLER_TOKENS` (ao menos 32 caracteres). A Library navega pelos data sources e confere os itens de uma Collection nele ([ADR-0045](adr/0045-collections-e-grants-no-modulo-library-com-a-arvore-do-core-por-uma-porta.md)). Sem eles, a API sobe e as rotas da Library falham. |
| `CORE_URL`, `CORE_RUN_WORKER_TOKEN` | run worker | não; os dois juntos | Endereço interno do Core e o token `run-worker` de `CORE_CALLER_TOKENS` (ao menos 32 caracteres). A tool `search_library` do agent busca nele, só nas Collections da Room ([ADR-0048](adr/0048-busca-do-agent-por-tool-com-refs-do-servidor-e-citacoes-no-message-posted.md)). Sem eles, o worker sobe e cada busca falha como tool que falhou. |
| `CREDENTIALS_URL`, `CREDENTIALS_API_TOKEN` | API | não; os dois juntos | Endereço interno do cofre e o token `api` de `CREDENTIALS_CALLER_TOKENS` (ao menos 32 caracteres). O Owner conecta o Notion e o Drive por ele: o cofre monta o endereço de autorização e troca o código ([ADR-0044](adr/0044-connectors-com-banco-proprio-e-fila-de-upsert-no-temporal.md)). Sem eles, a API sobe e conectar uma fonte falha. Nunca vai para o log. |
| `CREDENTIALS_URL`, `CREDENTIALS_RUN_WORKER_TOKEN` | run worker | não; os dois juntos | Endereço interno do cofre e o token `run-worker` de `CREDENTIALS_CALLER_TOKENS` (ao menos 32 caracteres). Uma operação de uma Tool lê nele o token da conta da Tool, a cada chamada ([ADR-0064](adr/0064-tools-no-run-filtradas-pela-room-com-leitura-no-laco-e-resultado-rotulado.md)). Sem eles, o worker sobe e cada operação diz ao agent que a Tool não respondeu. Nunca vai para o log. |
| `CONNECTORS_URL` | API | não; junto com `CONNECTORS_API_TOKEN` | Endereço interno dos Connectors. Os arquivos enviados à Library vão para lá ([ADR-0046](adr/0046-connection-de-arquivos-no-modulo-library-e-envio-pela-api-aos-connectors.md)). Sem ele, a API sobe e o envio e a lista de arquivos falham. |
| `TOOL_SERVER_ALLOWED_HOSTS` | API e run worker | não (vazio) | Hosts de servidores MCP de Tools (`host:port`, separados por vírgula) que a API pode chamar por HTTP simples num endereço desta máquina, como o Linear falso em desenvolvimento. Vazio, todo servidor de Tool tem de ser `https` num endereço público ([ADR-0063](adr/0063-tools-por-servidor-mcp-no-modulo-library-com-o-token-no-cofre.md)). A API recusa subir com ele em produção, e o run worker só o aceita com `NODE_ENV=development` (#384). |
| `TOOL_CATALOG_CLIENTS` | API | não (`[]`) | Os clientes OAuth que o catálogo de Tools registrou antes com o servidor de autorização de um servidor MCP (#642), em JSON: `[{"serverUrl","clientId","clientSecret","tokenEndpointAuthMethod","issuer"}]`. O cliente de um servidor listado vai em toda autorização nele; sem ele, o cofre registra um cliente dinâmico ([ADR-0077](adr/0077-oauth-de-servidor-mcp-remoto-no-cofre-com-o-cliente-na-conexao-do-workspace.md)). A API recusa subir com um valor que não seja JSON nesse formato. |
| `LIBRARY_UPLOAD_MAX_BYTES`, `LIBRARY_UPLOAD_TYPES` | API | não (52428800 e `md,txt,pdf,docx,pptx,csv`) | O maior arquivo que a Library aceita, em bytes, e os tipos aceitos, separados por vírgula. A API confere os dois antes de repassar o arquivo aos Connectors. Ao mudar o tamanho, dê o mesmo valor à web. |
| `CORE_DATABASE_URL` | Core | sim | Endereço do banco próprio do Core, `agora_core`, que guarda também os trechos e os vetores ([ADR-0128](adr/0128-busca-vetorial-do-core-em-pgvector.md)). O banco precisa existir, num Postgres com a extensão pgvector 0.8.6 ou mais nova: abaixo disso, ou sem ela, o Core recusa subir antes das migrations (#1128). O Core aplica as próprias migrations ao subir, que criam a extensão. |
| `CORE_CALLER_TOKENS` | Core | sim | Um token por serviço que chama o Core, `api=<token>,connectors=<token>,run-worker=<token>`, cada um com ao menos 32 caracteres. Nunca vai para o log. |
| `CORE_PORT` | Core | não (3100) | Porta HTTP do Core. |
| `CORE_MAX_DOCUMENT_TEXT_BYTES` | Core | não (2000000) | Texto guardado por documento; o que passa é cortado e a resposta diz `truncated`. |
| `CORE_MAX_TABLE_ROWS` | Core | não (50000) | Linhas lidas de uma tabela (CSV) na extração; as que passam ficam fora e a resposta diz `truncated`. |
| `CORE_EMBEDDER` | Core | não (`openai`) | O embedder: `openai` ou `fake`, o falso determinístico dos testes, para desenvolvimento, as jornadas e o smoke, nunca em produção. Outro valor recusa a partida. O log da partida diz o modelo ([ADR-0042](adr/0042-core-em-rust-com-qdrant-filtro-obrigatorio-e-tipos-gerados.md), #504). |
| `CORE_OPENAI_API_KEY` | Core | com `CORE_EMBEDDER=openai`, sim | Chave dos embeddings (`text-embedding-3-small`). Sem ela, o Core recusa a partida, em vez de trocar para o falso e mover os documentos para outra collection. |
| `CONNECTORS_DATABASE_URL` | Connectors | sim | Endereço do banco próprio dos Connectors, `agora_connectors` ([ADR-0044](adr/0044-connectors-com-banco-proprio-e-fila-de-upsert-no-temporal.md)); o serviço não conhece outro. Aplica as próprias migrations ao subir; com `NODE_ENV=development`, cria o banco se faltar. |
| `CONNECTORS_API_TOKEN` | Connectors e API | sim nos Connectors; na API, junto com `CONNECTORS_URL` | Token que a API apresenta nas rotas internas (`/v1/*`), com ao menos 32 caracteres; os Connectors o devolvem na única rota interna da API que chamam (ADR-0159). Nunca vai para o log. |
| `CONNECTORS_CORE_URL`, `CONNECTORS_CORE_TOKEN` | Connectors | sim | Endereço do Core e o token dos Connectors no `CORE_CALLER_TOKENS` dele. |
| `CONNECTORS_CORE_TIMEOUT_MS` | Connectors | não (120000) | Tempo máximo de uma chamada ao Core; vencido, a tentativa é repetida. |
| `CONNECTORS_S3_ENDPOINT`, `CONNECTORS_S3_REGION`, `CONNECTORS_S3_BUCKET`, `CONNECTORS_S3_ACCESS_KEY_ID`, `CONNECTORS_S3_SECRET_ACCESS_KEY`, `CONNECTORS_S3_FORCE_PATH_STYLE` | Connectors | o bucket e as credenciais, sim; os demais, não (endpoint da AWS, `us-east-1`, `false`) | Armazenamento de objetos dos payloads da fila e dos arquivos enviados: o bucket do Railway no staging, o serviço `s3` do `compose.yaml` aqui (com `CONNECTORS_S3_FORCE_PATH_STYLE=true`). O endpoint precisa ser alcançável pelo navegador: o arquivo de uma citação abre por um endereço assinado nele ([ADR-0048](adr/0048-busca-do-agent-por-tool-com-refs-do-servidor-e-citacoes-no-message-posted.md)). |
| `CONNECTORS_UPSERT_CONCURRENCY`, `CONNECTORS_UPSERT_MAX_ATTEMPTS`, `CONNECTORS_UPSERT_RETRY_INITIAL_MS`, `CONNECTORS_UPSERT_RETRY_MAX_MS` | Connectors | não (4, 10, 2000, 300000) | Vazão e novas tentativas da fila de upsert: quantos documentos vão ao Core ao mesmo tempo, tentativas e a espera, que dobra a cada tentativa até o teto. |
| `CONNECTORS_CREDENTIALS_URL`, `CONNECTORS_CREDENTIALS_TOKEN` | Connectors | não; os dois juntos | O cofre e o token `connectors` do `CREDENTIALS_CALLER_TOKENS`, para ler o access token de uma Connection a cada lote do sync ([ADR-0049](adr/0049-connector-do-notion-por-http-com-lista-de-trabalho-e-estado-nos-connectors.md)). Sem eles o serviço sobe e as Connections do Notion respondem como indisponíveis. |
| `CONNECTORS_AGORA_API_URL` | Connectors | não | Endereço interno da API, perguntado antes de cada documento ir ao Core se o plano do workspace deixa indexar mais, com o `CONNECTORS_API_TOKEN` ([ADR-0159](adr/0159-limites-de-armazenamento-no-upload-e-na-indexacao.md)). Sem ele, nada é perguntado e todo documento segue; a API sem resposta também deixa seguir. |
| `CONNECTORS_NOTION_API_URL`, `CONNECTORS_NOTION_VERSION`, `CONNECTORS_NOTION_MIN_INTERVAL_MS` | Connectors | não (`https://api.notion.com`, `2026-03-11`, 350) | A API pública do Notion, a versão pedida em toda chamada e o menor intervalo entre duas chamadas de um sync, cerca de 3 por segundo ([ADR-0049](adr/0049-connector-do-notion-por-http-com-lista-de-trabalho-e-estado-nos-connectors.md)). |
| `CONNECTORS_GOOGLE_DRIVE_API_URL`, `CONNECTORS_GOOGLE_SHEETS_API_URL`, `CONNECTORS_GOOGLE_DRIVE_MIN_INTERVAL_MS`, `CONNECTORS_GOOGLE_SHEETS_MIN_INTERVAL_MS` | Connectors | não (`https://www.googleapis.com`, `https://sheets.googleapis.com`, 100, 1000) | A Drive API v3 e a Sheets API v4 do Google e o menor intervalo entre duas chamadas de um sync a cada uma; a Sheets API dá 60 leituras por minuto por usuário ([ADR-0050](adr/0050-connector-do-google-drive-por-http-com-pastas-tipos-e-ignorados.md)). |
| `CONNECTORS_SYNC_CONCURRENCY` | Connectors | não (2) | Quantos syncs leem as suas fontes ao mesmo tempo, num worker. |
| `CONNECTORS_ROOTS_CONCURRENCY` | Connectors | não (2) | Quantas leituras das raízes do Notion rodam ao mesmo tempo, no worker da task queue `connectors-roots` (ADR-0085). |
| `CONNECTORS_SYNC_MAX_ATTEMPTS`, `CONNECTORS_SYNC_RETRY_INITIAL_MS`, `CONNECTORS_SYNC_RETRY_MAX_MS` | Connectors | não (12, 5000, 600000) | Novas tentativas de um lote do sync (ler a fonte, olhar as mudanças, tirar do Core), com a espera dobrando até o teto. Esgotadas, o sync fica atrasado e repete o passo depois de uma espera que começa no teto e dobra até uma hora (#317). |
| `CONNECTORS_GOOGLE_DRIVE_CYCLE_INTERVAL_MS` | Connectors | não (300000) | Depois da carga, de quanto em quanto tempo um connector do Google Drive lê as mudanças do Drive pela Changes API ([ADR-0050](adr/0050-connector-do-google-drive-por-http-com-pastas-tipos-e-ignorados.md), #254). |
| `CONNECTORS_NOTION_CYCLE_INTERVAL_MS`, `CONNECTORS_NOTION_SWEEP_INTERVAL_MS` | Connectors | não (120000, 600000) | Depois da carga, de quanto em quanto tempo um connector do Notion lê o que mudou e varre o que sumiu da seleção; a varredura não pode ser mais frequente que o ciclo ([ADR-0049](adr/0049-connector-do-notion-por-http-com-lista-de-trabalho-e-estado-nos-connectors.md), #252). |
| `CONNECTORS_PORT` | Connectors | não (3300) | Porta HTTP dos Connectors. |
| `TEST_S3_URL` | testes dos Connectors | sim | Servidor S3 dos testes, com as credenciais no endereço (`http://<chave>:<segredo>@host:porta`); cada arquivo de teste cria o próprio bucket e o apaga no fim. |
| `CREDENTIALS_DATABASE_URL` | Connection Credentials | sim | Endereço do banco próprio do cofre, `agora_credentials` ([ADR-0043](adr/0043-cofre-de-credenciais-com-chave-do-ambiente-ate-a-99.md)). O banco precisa existir; o cofre aplica as próprias migrations ao subir. |
| `CREDENTIALS_ENCRYPTION_KEY` | Connection Credentials | sim | Chave que cifra os tokens das Connections: 32 bytes em 64 caracteres hexadecimais (`openssl rand -hex 32`). Sem ela o cofre não sobe. Uma por ambiente; trocá-la deixa ilegíveis os tokens já guardados até a #99. Nunca vai para o log. |
| `CREDENTIALS_CALLER_TOKENS` | Connection Credentials | sim | Um token por serviço que chama o cofre, `api=<token>,connectors=<token>,run-worker=<token>` (o `run-worker` é opcional até a #384), cada um com ao menos 32 caracteres. Só o dos Connectors lê o token de uma fonte, e só o do Run Worker o de uma Tool (`mcp`, [ADR-0063](adr/0063-tools-por-servidor-mcp-no-modulo-library-com-o-token-no-cofre.md)). Nunca vai para o log. |
| `CREDENTIALS_NOTION_CLIENT_ID`, `CREDENTIALS_NOTION_CLIENT_SECRET`, `CREDENTIALS_GOOGLE_CLIENT_ID`, `CREDENTIALS_GOOGLE_CLIENT_SECRET` | Connection Credentials | não; cada par junto | Os clientes OAuth da integração pública do Notion e do Google (#239). Só no ambiente do cofre. Sem o par, o cofre sobe e conectar aquela fonte responde `provider_not_configured`. Os endpoints de cada provedor mudam por `CREDENTIALS_<NOTION\|GOOGLE>_AUTHORIZE_URL`, `_TOKEN_URL` e `CREDENTIALS_GOOGLE_ACCOUNT_URL`, para um provedor falso ([ADR-0043](adr/0043-cofre-de-credenciais-com-chave-do-ambiente-ate-a-99.md)). O secret nunca vai para o log. |
| `CREDENTIALS_OPENAI_CODEX_CLIENT_ID` | Connection Credentials | não | O cliente público com que a assinatura do ChatGPT (Codex) de um workspace entra, por device code (#1165, [ADR-0133](adr/0133-assinatura-codex-no-cofre-por-device-code.md)). Não tem secret. Vazio, o cofre sobe e conectar uma assinatura responde `provider_not_configured`. `CREDENTIALS_OPENAI_CODEX_BASE_URL` aponta a entrada para um provedor falso (por padrão, `https://auth.openai.com`). |
| `CREDENTIALS_MCP_ALLOWED_HOSTS` | Connection Credentials | não (vazio) | Hosts de servidores MCP (`host:port`, separados por vírgula) que o cofre pode chamar por HTTP simples num endereço desta máquina ao descobrir o servidor de autorização (#621), como o `TOOL_SERVER_ALLOWED_HOSTS` da API. Só aceita `127.0.0.1`, `[::1]` ou `localhost` com porta: com outro host o cofre não sobe ([ADR-0077](adr/0077-oauth-de-servidor-mcp-remoto-no-cofre-com-o-cliente-na-conexao-do-workspace.md)). Vazio, que é o certo em produção, todo servidor e todo endereço dos metadados dele têm de ser `https` num endereço público. |
| `CREDENTIALS_PORT` | Connection Credentials | não (3200) | Porta HTTP do cofre. |
| `TEST_DATABASE_ADMIN_URL`, `TEST_REDIS_URL` | testes | sim | Postgres (com permissão de criar bancos) e Valkey dos testes. |
| `POSTGRES_PORT`, `REDIS_PORT`, `TEMPORAL_PORT`, `TEMPORAL_UI_PORT`, `S3_PORT` | `compose.yaml` | não | Portas publicadas na sua máquina, só em `127.0.0.1`. |

A API valida as variáveis ao subir. Se faltar uma obrigatória, ela não sobe e a mensagem diz o nome: `Invalid environment: API_DATABASE_URL is required`.

Um valor fora da lista de `NODE_ENV`, como `NODE_ENV=staging`, também impede a partida, mesmo com `LOG_ERROR_STACK_FULL=false`. Por padrão, o log registra só os quadros da pilha, sem a mensagem da exceção; para depuração local, use `NODE_ENV=development LOG_ERROR_STACK_FULL=true`.

## Imagens de contêiner

Cada serviço tem a sua imagem, construída a partir da raiz do repositório (as do Core e do cofre, a partir de `rust/`), e sobe só com variáveis de ambiente. Nada depende de um provedor de nuvem.

```bash
docker build -f apps/api/Dockerfile -t agora-api .
docker build -f apps/web/Dockerfile -t agora-web .
docker build -f apps/run-worker/Dockerfile -t agora-run-worker .
docker build -f rust/crates/core/Dockerfile -t agora-core rust
docker build -f rust/crates/credentials/Dockerfile -t agora-credentials rust

docker run -e API_DATABASE_URL=... agora-api node dist/migrate.mjs   # aplica as migrations; o banco precisa existir
docker run -p 3000:3000 -e API_DATABASE_URL=... -e REDIS_URL=... -e BETTER_AUTH_URL=https://<endereço-da-web>/api/auth -e BETTER_AUTH_SECRET=... -e GOOGLE_CLIENT_ID=... -e GOOGLE_CLIENT_SECRET=... -e MICROSOFT_CLIENT_ID=... -e MICROSOFT_CLIENT_SECRET=... -e RESEND_API_KEY=... -e RESEND_FROM=... agora-api
docker run -p 8080:8080 -e API_ORIGIN=http://<endereço-da-api>:3000 -e NGINX_RESOLVER=<servidor-dns> agora-web
docker run -p 3100:3100 -e CORE_DATABASE_URL=... -e CORE_CALLER_TOKENS=api=... -e CORE_OPENAI_API_KEY=... agora-core
docker run -p 3200:3200 -e CREDENTIALS_DATABASE_URL=... -e CREDENTIALS_ENCRYPTION_KEY=... -e CREDENTIALS_CALLER_TOKENS=api=...,connectors=... agora-credentials
```

A imagem da web serve os arquivos estáticos com nginx e encaminha `/api` para `API_ORIGIN`, de modo que o navegador sempre fala com uma origem só. O ambiente de staging, e como operá-lo, está em [`docs/staging.md`](staging.md).

## Observabilidade

A API escreve uma linha JSON por evento na saída padrão. Toda requisição recebe um id, devolvido no cabeçalho `x-request-id` e repetido em cada linha de log daquela requisição. Erros não tratados são registrados com stack e com o id, e a resposta sai sem detalhes internos. `GET /health` é a sonda: 200 com Postgres e Redis no ar, 503 dizendo qual deles está fora. O conteúdo das mensagens das Rooms não vai para os logs.
