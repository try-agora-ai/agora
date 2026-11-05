# Ambiente e validação do Ágora

Referência técnica para executar o projeto em um checkout ou git worktree. Branches e destinos de pull request seguem o [ADR-0016](adr/0016-modelo-de-branches-development-e-main.md). Revisão de código segue [REVIEW.md](REVIEW.md).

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

- **`pre-push`:** recusa push em `development` e `main`; roda Biome nos arquivos alterados e `tsc` nos projetos afetados. Faça o push do commit que está no worktree, sem alteração pendente nos arquivos do diff.
- **`pre-commit`:** recusa segredo no que está em stage. Valor falso de teste é montado em tempo de execução, para nunca aparecer inteiro no código.
- **Guarda de comandos (`scripts/agent-hooks/guard.mjs`):** é chamada pelo Claude Code e pelo Codex antes de cada comando. Recusa merge sem `local-ci` verde no head do PR, merge ou PR para a `main`, deploy em produção, `--no-verify` e edição à mão de arquivo protegido. Toda recusa diz o motivo e o caminho certo. Erro interno dela deixa o comando passar e fica em `~/.local/state/agora/agent-guard-errors.log`.

**No Codex,** hook de projeto só roda em projeto confiável e com o hash aprovado em `/hooks`, por caminho de worktree. Por isso, a guarda entra por uma entrada de usuário em `~/.codex/hooks.json`, que chama a guarda do worktree atual e é aprovada uma vez, pelo fundador. Máquina sem essa entrada aprovada fica só com os git hooks.

## Validação do diff

Enquanto trabalha, e antes de entregar a branch, conclua `bun install --frozen-lockfile`, `bun run verify:changed` e `bun run check:pr <arquivo> --before-review`. O flag dispensa só a revisão independente, que o CI local confere sem ele. Em issue M ou G, o plano é comentado na issue antes do código, e o check confere. Registre comandos e resultados na descrição. O histórico publicado fica como está: corrija com um commit novo e envie com `git push` simples, sem rebase, amend nem `--force` numa branch já enviada. `verify:changed` compara com `origin/development`, incluindo alterações não commitadas e arquivos novos, e seleciona os checks e testes afetados, sem executar e2e enquanto não houver servidor dedicado de CI ([ADR-0092](adr/0092-e2e-nightly-only-until-dedicated-ci.md), #842). Mudança apenas em documentação não seleciona testes de pacote.

O teste de mutação do diff e sua prova seguem o [ADR-0075](adr/0075-diff-mutation-testing.md) e [REVIEW.md](REVIEW.md). Use a ferramenta atual em vez de repetir manualmente um procedimento antigo. Quando os testes do plano levam mais de 5 minutos antes do primeiro mutante, o comando para com "the initial test run … did not end"; dê mais tempo com `bun run test:mutation:changed --dry-run-timeout-minutes <minutos>`, dentro do limite total de 10 minutos.

## Antes do merge

O caminho único de publicar é `bun run publish:pr <branch> <arquivo-da-descrição>` (ADR-0087). Ele acha o worktree da branch, traz a `development`, roda `check:pr`, envia a branch, abre ou atualiza o pull request, roda o CI local e faz o merge com o status `local-ci` verde naquele commit exato. Só depois de o GitHub responder `merged=true` ele apaga a branch, a infraestrutura própria e o worktree. Conflito, CI vermelho, `development` que andou durante a execução, commit novo no worktree durante a execução ou merge recusado param tudo e não limpam nada; a saída diz o que fazer. Trabalho que aparece no worktree durante o próprio merge também não é apagado: o pull request entra, e a saída traz `CLEANUP_SKIPPED`.

`bun run ci:local <PR>` é só a verificação: roda no commit do pull request e publica `local-ci`, com `success`, `failure` ou, quando a máquina não pôde julgar o código (sem disco, infraestrutura fora do ar), `error`. Ele recusa branch atrás da `development`. Roda um por vez, com trava em `~/.local/state/agora/ci/`, onde também ficam os logs, num único worktree de CI (`agora-wt-ci`), que não deve ser usado para outra coisa. Usa a infraestrutura compartilhada, sem tocar nela; só um diff em `compose.yaml` ou `docker/` sobe uma própria, removida ao fim. O `.env` de quem chama não passa para os passos. Exige Node 24 (`nvm use`) e não atende promoção para a `main`.

| Sempre roda | Conforme o diff |
| --- | --- |
| Instalação, auditoria, checks estáticos com lint inteiro, typecheck inteiro, `test:scripts`, mutação do diff, formato do pull request | Testes do pacote alterado e dos que dependem dele; build; orçamento do bundle da web; imagens; Rust; modelo de arquitetura |

As regras estão em `scripts/ci-plan.mjs`:

- **Só documentos:** só a primeira coluna.
- **Teste alterado:** só os testes do pacote. **Spec ou helper de e2e alterado:** sem execução de jornadas.
- **Código em `apps/`, `packages/` ou `rust/`:** testes dos pacotes afetados e seus dependentes, build e Rust conforme o caminho; sem e2e.
- **Imagens:** só com Dockerfile, nginx, `bun.lock`, compose, `docker/`, o script de smoke ou dependência de produção.
- **`package.json`:** mudança só em `scripts` não seleciona nada. Dependência de desenvolvimento roda os testes do pacote. Dependência de produção ou catálogo roda também build e imagens.
- **Caminho que nenhuma regra conhece:** testes de todos os pacotes, Rust e build. Um diff vazio mantém o plano completo, exceto e2e.

O e2e fica somente na noturna até haver servidor dedicado de CI, por decisão do fundador em 2026-11-04 (#842, ADR-0092). Um PR pode quebrar uma jornada e só a noturna pega. `e2e/spec-map.json`, a seleção por caminho e a dependência da jornada de permissões em `library-na-room` ficam preservados para a volta; quem cria um spec mantém o mapa atualizado. `bun run test:e2e <spec>` continua disponível à mão. Os demais passos e os portões de push, merge e promoção não mudam.

Passos em paralelo: checks e a nova tentativa ficam limitados à metade dos núcleos, e as suítes de teste rodam em pares, porque dividem o Postgres com a máquina toda. A mutação roda sozinha, porque reescreve as fontes. Um passo que falhou só por tempo esgotado, com a máquina carregada, roda de novo uma vez, depois que ela acalma.

### Rodada noturna

Às 3h, um timer de usuário do systemd roda a suíte inteira, com imagens e todo o e2e, na `development`, com infraestrutura própria e na mesma trava. Se falhar, ou não conseguir rodar, abre ou atualiza a issue `Rodada noturna vermelha na development`. Enquanto essa issue estiver aberta, o `publish:pr` avisa com `BASE_RED` que a base está vermelha, sem impedir a publicação, porque o pull request pode ser o conserto. A rodada verde fecha a issue. O resultado também vira o status `nightly` do commit, que a promoção confere. O último log é `~/.local/state/agora/ci/nightly.log`, e `nightly-history.txt`, ao lado, guarda uma linha por execução. Para rodar agora: `bun run ci:nightly`.

Para instalar o timer, uma vez, depois que o script estiver no checkout principal, que é de onde ele parte:

```bash
systemctl --user link ~/work/agora/scripts/systemd/agora-ci-nightly.service
systemctl --user enable --now ~/work/agora/scripts/systemd/agora-ci-nightly.timer
```

### E2e instável

Na rodada noturna, toda jornada e2e que falha roda de novo uma vez, com a máquina calma. Se falhar de novo, o passo fica vermelho, esteja ela na quarentena ou não. Se passar, é instabilidade: não bloqueia e fica no registro local (`flaky-ledger.txt`). A partir da segunda instabilidade, o CI abre ou atualiza a issue da jornada, com comandos e traces a preencher.

O registro não põe ninguém em quarentena. A lista `e2e/quarantine.txt` só muda por commit revisado, com o spec, o título e a issue. Estar nela só significa que a jornada já tem issue, e o CI deixa de avisar sobre ela: a quarentena não adiciona `.skip` ou retry ao teste e não transforma falha reproduzível em aprovação. A issue registra a causa e a prova da correção antes de o teste sair da lista.

### Merge da `development` depois da revisão

Um merge com `development` que altere código depois da revisão exige conferir o intervalo novo, inclusive chamadores fora do diff original. Só documentos e merge sem conflito dispensam essa conferência.

### GitHub Actions

Os workflows ficam no repositório só com disparo manual (`workflow_dispatch`): o Actions está suspenso, e um X vermelho em todo push não diz nada. O portão é o status `local-ci`. A atualização semanal das skills e o relatório de branches paradas também só rodam quando disparados.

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

A promoção exige a suíte inteira verde no commit (ADR-0087). A rodada noturna publica o status `nightly` no commit da `development`, e `bun run publish:pr development <descrição>` recusa abrir o pull request para a `main` sem `success` nesse commit exato. Se a `development` andou depois da noite, rode `bun run ci:nightly`. O comando só abre ou atualiza o pull request; o merge é do fundador, e a guarda recusa o comando a agentes. O plano do GitHub não tem proteção de branch, então nada impede um merge direto pela página: lá, confira o status `nightly` no commit.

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
