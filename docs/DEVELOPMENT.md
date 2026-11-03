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

Enquanto trabalha, e antes de entregar a branch, conclua `bun install --frozen-lockfile`, `bun run verify:changed` e `bun run check:pr <arquivo> --before-review`. O flag dispensa só a revisão independente, que o CI local confere sem ele. Em issue M ou G, o plano é comentado na issue antes do código, e o check confere. Registre comandos e resultados na descrição. O histórico publicado fica como está: corrija com um commit novo e envie com `git push` simples, sem rebase, amend nem `--force` numa branch já enviada. `verify:changed` compara com `origin/development`, incluindo alterações não commitadas e arquivos novos, e seleciona os checks e testes afetados. Mudança apenas em documentação não seleciona testes de pacote.
