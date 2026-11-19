# ADR-0087: O que precisa valer sempre fica em git hook e numa guarda de comandos compartilhada entre Claude Code e Codex; merge só com `local-ci` verde no commit exato, e só o fundador aprova a `main`

Status: aceita (2026-11-03); e2e restrito à noturna até o servidor dedicado, sem mudar os portões (ADR-0092); o passo de mutação do `local-ci` aceita o recibo verde do autor no mesmo commit, árvore e base (ADR-0108); o Actions volta, pago, em runners da Blacksmith, em sombra e sem virar portão (ADR-0130); o `publish:pr` recusa checkout atrás da `development`, e o pull request que muda o plano do CI segue o caminho de `docs/DEVELOPMENT.md` (#1129); o `pre-push` imprime a própria duração e tem meta de 9 s (#1092); o portão de merge na `development` passa a ser o CI do Actions verde no commit exato, com o `local-ci` como reserva por decisão do fundador (#1148); o status `nightly` vem da execução terminada do `ci.yml`, a cada push na `development` (#1086)
Data: 2026-11-03
Origem: #817 (épico #816). Decisões do fundador de 2026-11-03: o agente faz merge na `development` só com o CI local verde; só o fundador aprova a promoção para a `main`; no máximo 3 autores simultâneos por projeto; sem pagar GitHub Actions; a regra fica em git hook e em script compartilhado, e não só em linha de instrução. Aplica o ADR-0016 (branches) e o ADR-0003 (migration aplicada não muda).

## Contexto

Em 2026-10-31 PRs foram publicados sem passar pelo CI local, e a `development` precisou de pelo menos 8 PRs de conserto. Os três últimos PRs que entraram antes desta decisão (#813, #814 e #815) não têm status `local-ci` no commit. O repositório não tinha git hook, o plano do GitHub não permite trava automática, e o Actions está suspenso. Os autores trabalham em dois harnesses, Claude Code e Codex.

## Decisão

- **Git hooks versionados, em `.githooks/`,** ativados pelo `prepare` do `bun install` com `core.hooksPath` relativo, o que vale em todo worktree. Valem para qualquer processo, com ou sem harness.
  - `pre-push`: recusa push em `development` e `main`, deleção inclusive; roda Biome nos arquivos alterados e `tsc` nos projetos afetados. Recusa o push de um commit que não seja o checado no worktree, ou com arquivo do diff sujo, porque lint e tipos leem o working tree.
  - `pre-commit`: procura segredo no índice. A guarda vê `git add x && git commit` antes do `add`; só aqui o índice é o definitivo.
- **Uma guarda de comandos,** `scripts/agent-hooks/guard.mjs`, sem dependência. Cada harness tem uma casca de uma linha (`.claude/settings.json`, `.codex/hooks.json`). A entrada é o JSON do `PreToolUse`; a recusa é saída 2 com motivo e caminho certo no stderr, que é o contrato comum aos dois. A guarda bloqueia:
  - merge de PR (`gh pr merge`, `gh api`, GraphQL, `curl`) sem `local-ci` = `success` no head do PR, e escrever status de commit à mão, qualquer que seja o contexto, com `local-ci` e `nightly` como os que os portões leem;
  - qualquer merge ou PR para a `main` deste repositório, também por `publish:pr development`. A `main` de outro repositório segue o fluxo dele: o agente abre o PR quando o alvo é, com certeza, outro repositório (decisão do fundador de 2026-11-04, depois de a guarda barrar um PR do site). Alvo em variável, `GH_REPO` ou `origin` ilegível contam como este repositório. Limites, como os demais desta guarda, que evita engano e não um agente determinado: `cd` com variável, `pushd` e `$(cd …)` confundem o diretório; `GH_REPO` exportado antes, outro remote e `gh repo set-default` não são lidos;
  - deploy em produção, e também deploy sem ambiente literal, porque o padrão pode ser produção: `wrangler deploy`, `cf deploy` e todo comando do Railway fora de uma lista de leitura. `--help` e `--dry-run` passam;
  - segredo no diff de `git commit`;
  - desligar os hooks (`--no-verify`, `core.hooksPath`);
  - editar à mão migration já aplicada, `packages/domain/migrations/meta`, `apps/web/src/components/ui` e as skills de `skills-lock.json`, pela ferramenta de arquivo ou por escrita no shell. Migration ainda não aplicada, a que não existe em `origin/development` nem em `origin/main`, continua editável.
- **Promoção com a suíte inteira no commit.** A rodada noturna publica o status `nightly` no commit da `development`, e `bun run publish:pr development`, comando do fundador, só abre o PR para a `main` com `success` naquele commit exato. Sem proteção de branch no plano, um merge direto pela página continua possível: lá o status é um sinal, não uma trava.
- **Comando é separado de texto** por um leitor de shell próprio: o que está em `--body`, heredoc ou `hc-project send` é texto; o que está em `$(…)`, `bash -c`, `eval` ou `hc run` é comando.
- **Falha aberta só em erro interno.** Um defeito da guarda deixa o comando passar e registra o erro em `~/.local/state/agora/agent-guard-errors.log`, sem o texto do comando. `gh` sem resposta é outra coisa: o status não foi confirmado, e o merge é recusado.

## Emenda (#1086): o `nightly` vem de cada push na `development`

Data: 2026-11-18. Parte do CI rápido (direcionamento do fundador de 2026-11-17).

- **De onde vem.** O workflow `nightly-status.yml` roda quando termina uma execução do `ci.yml` fora de pull request (cada push na `development` e cada disparo manual) e publica `nightly` no commit exato da execução: `success` só quando todos os jobs passaram, o `Time budgets` (ADR-0015, #1090) incluído; um job vermelho, pulado, cancelado ou acima do orçamento dá `failure`, com os nomes na descrição e o link da execução (`scripts/ci-nightly-status.mjs`). O plano fora de pull request é a suíte inteira, com todo o e2e (ADR-0092, emenda do #1086).
- **A issue da base vermelha.** Quando o commit ainda é a cabeça da `development`, o mesmo job abre ou atualiza a issue `Rodada noturna vermelha na development` num vermelho, e a fecha num verde; o `publish:pr` continua avisando `BASE_RED` enquanto ela estiver aberta. Um commit antigo que termina depois de um novo só recebe o status. O status vem antes da issue, e uma falha do `gh` na issue não muda o status.
- **A promoção:** `publish:pr development` exige `nightly` = `success` no commit exato. Com um status por push, ele existe em cada commit da `development` que o Actions julgou. Como a mutação saiu do `nightly`, a promoção também para com a issue `Mutantes sobreviventes na development` aberta (ADR-0114, emenda do #1086).
- **A rodada noturna local** (`bun run ci:nightly`) fica como alternativa à mão, para quando o Actions não roda; ela publica o mesmo status, com a mesma suíte. O timer do systemd deixa de ser necessário.
- **A mutação** sai do `nightly` e roda num workflow diário próprio (ADR-0114, emenda do #1086).

## Emenda (#1092): o `pre-push` mede a si mesmo e fica abaixo de 9 s

Data: 2026-11-18. Parte do CI rápido (direcionamento do fundador de 2026-11-17).

- **A meta passa de 30 s para 9 s** num diff típico. O típico vem dos últimos 100 pull requests que entraram na `development`: 52 alcançam o `packages/domain` ou os contratos e checam quase todos os projetos, 27 só o `apps/web`, 20 nenhum projeto ou só as raízes (`tests` e `e2e`). O p50 cai no primeiro grupo.
- **O hook imprime a duração toda vez**, passando ou recusando: `pre-push: ok in 7.6s` ou `pre-push: refused in 7.6s`.
- **Lint e tipos rodam lado a lado.** O Biome leva cerca de 2,4 s mesmo num arquivo só, e antes ele terminava para os tipos começarem.
- **De 4 projetos em diante, cada `bun check` roda com uma thread** (`--threads=1`). Cada um usa todos os núcleos por padrão, e sete lado a lado passam do número de núcleos. Com 3 projetos, o padrão continua mais rápido (4,3 s contra 5,1 s).
- **Tempos** (máquina de 16 núcleos com outros agentes rodando, load de 14 a 35, Bun 1.4.3; hook antigo e novo alternados no mesmo commit; mediana de 5):

  | Diff de um pacote | Projetos checados | Antes | Depois |
  | --- | --- | --- | --- |
  | `apps/web` | 3 | 7,0 s | 6,4 s |
  | `apps/api` | 4 | 8,7 s | 6,9 s |
  | `packages/domain` | 7 | 10,3 s | 7,8 s |
  | `packages/contracts` | 9 | 10,7 s | 7,9 s |

  O tempo depende do arquivo e da carga. Num arquivo de `packages/domain/src/adapters`, a mediana ficou em 12,0 s antes e 9,0 s depois (load de 7 a 30); a revisão independente mediu 9,6 s depois, com a máquina ocupada. Por isso o p50 de uma mudança no domain fica entre 7,8 e 9,6 s, no limite da meta. O motivo é o Biome: ele gasta cerca de 18 s de CPU mesmo num arquivo só (3,1 s com todos os núcleos, 9,0 s com uma thread) e disputa os núcleos com os 7 `bun check`. Limitar o Biome a 2 threads não mudou o resultado além do ruído. O próximo ganho é descobrir por que o Biome varre o projeto para checar um arquivo.

  Presos a 4 núcleos (`taskset -c 0-3`, 2 rodadas), uma mudança nos contratos cai de 22,5 a 25,0 s para 13,6 a 15,1 s; uma no `apps/web` fica igual, entre 13,2 e 14,2 s.

## Alternativas rejeitadas

- **Só linha no `AGENTS.md`:** foi o que falhou em 2026-10-31.
- **Trava no GitHub (branch protection ou merge queue) e Actions:** pedem plano pago, o que o fundador descartou.
- **Husky ou lint-staged:** dependência nova para o que um `sh` de uma linha resolve.
- **Regex sobre o comando inteiro:** bloquearia `gh pr create --body "..."` que cita um merge, e quem é barrado sem motivo aprende a contornar.
- **Uma guarda em cada harness:** as duas divergiriam. A regra mora num lugar só.
- **Rodar a verificação inteira no pre-push:** é o `ci:local` (#818). O pre-push fica abaixo de 9 s num diff típico (emenda da #1092), senão as pessoas e os agentes querem pular.

## Consequências

- Mais fácil: a regra deixa de depender de memória, e toda recusa diz o caminho certo.
- Falso positivo aceito: `checkPublish` olha qualquer programa, então `git log scripts/publish-pr.mjs development` é recusado com um motivo que não se aplica; escreva o comando de outro jeito.
- Mais difícil: push com arquivo do diff sujo, ou de branch que não está no worktree, é recusado; um hook novo no Codex precisa de aprovação.
- Proibido: `--no-verify`, desligar `core.hooksPath`, postar `local-ci` ou `nightly` à mão, agente fazer merge ou abrir PR para a `main`.
- **A guarda é trilho, não sandbox.** Ela evita engano, não um agente determinado: lê o comando, sem executá-lo, e não acompanha variável. `curl` e `wget` são julgados pelo texto: citar `/statuses/` ou um caminho de merge recusa, em qualquer método, e status se lê com `gh api`. Merge com variável na forma direta é recusado (`gh pr merge "$PR"`, `$GH pr merge 5`, `gh api -X PUT repos/$REPO/pulls/5/merge`). Continuam fora, e a revisão é quem pega:
  - comando dentro de arquivo de script (`bash x.sh`), de propósito: é por script que o CI local publica;
  - `publish:pr` atrás de script em arquivo, e a rodada chamada de outro worktree, que postaria `nightly` com a suíte daquele worktree;
  - texto levado ao shell por pipe (`echo '…' | bash`), variável com o comando (`$cmd`, `eval "$cmd"`, `gh pr $x 5`), `awk 'BEGIN{system(…)}'` e linguagem interpretada fora de `-c`/`-e`;
  - `curl` atrás de outro programa (`env T=1 curl …`, `timeout 5 curl …`) e GraphQL com a query em arquivo ou variável;
  - fora do texto do comando: `curl -d @x "$URL"` com o caminho em variável, `curl -K arquivo`, `gh api repos/o/r/$P/abc -f …`, `gh api "repos/o/r/$(echo statuses)/abc" …` e caminho codificado (`%73tatuses`);
  - `node --eval=…` e `--print=`, `timeout 5 node -e …`, `env X=1 node -e …`, `node <<< '…'` e nome montado em tempo de execução (`m["post"+"Status"]`), inclusive com `postStatus`;
  - escrita em branch protegida por `curl` com outra grafia de método ou flag (`curl -sX PATCH …/git/refs/heads/main`, `curl -sd x …/git/refs/heads/development`), porque essa regra ainda decide pela flag, e não pelo texto;
  - `publish:pr` por fan-out (`echo development /tmp/b.md | xargs bun run publish:pr`, `xargs -I% …`, `parallel … ::: development`). O efeito é abrir o PR para a `main`, sem merge e só com `nightly` verde;
  - escrita em arquivo protegido com caminho em variável (`echo x >> "$f"`), `cp -t`, `find -delete`, `patch`, `git apply`, `git -C . rm` e `rm -rf .` na raiz;
  - apagar ou desligar os próprios hooks (`rm -rf .githooks`, `chmod -x`), que aparece no diff do pull request;
  - escrita direta na `main` por `gh api …/contents`, ambiente de PR em variável (`--base "$BASE"`, com o merge para a `main` ainda recusado depois) e produção por `wrangler rollback`, `wrangler secret put` ou outro comando fora da lista.

  Entre conferir o status e o merge, o head do PR pode mudar. A busca de segredo olha formas com prefixo reconhecível, para não barrar commit à toa; atribuição sem prefixo (`RAILWAY_TOKEN=…`) passa.
- **O plano do CI vem do checkout de quem publica, não da branch julgada** (#1129). O plano é carregado quando o `publish:pr` começa, e o merge que ele faz depois não o troca; por isso ele recusa checkout atrás de `origin/development`, inclusive o worktree da própria branch. O pull request que muda `scripts/ci-plan.mjs` é julgado pelo plano da `development`; ser julgado pelo próprio plano, publicando do seu worktree em dia, é decisão do fundador, registrada na descrição (caso da #1124). O caminho está em `docs/DEVELOPMENT.md`.
- **O Codex só roda hook de projeto com o projeto confiável e o hash aprovado em `/hooks`, por caminho.** Num worktree sem essa aprovação, o Codex fica só com os git hooks. Provado em sessão real em 2026-11-03: sem aprovação, o comando proibido chegou a executar.

## Emenda (#1148): o portão de merge na `development` passa a ser o CI do Actions

Data: 2026-11-18. Decisão do fundador de 2026-11-18, antecipando a troca prevista no ADR-0130: o `local-ci` depende da carga de uma máquina só, que reiniciou duas vezes em dois dias, derrubou publicações por carga e segurou a fila quando outro projeto testava ao mesmo tempo. Riscos aceitos pelo fundador: pouco histórico de execuções verdes do Actions e custo recorrente da Blacksmith. Substitui, no que segue, o "merge só com `local-ci` verde" do título e da decisão.

- **O que libera o merge é o Actions verde no commit exato.** A regra fica em `scripts/agent-hooks/actions-gate.mjs`, lida igual pelo `publish:pr` e pela guarda: a execução mais nova de `.github/workflows/ci.yml` e a de `.github/workflows/pr-format.yml`, do evento `pull_request`, daquele pull request e daquele commit, concluídas com `success`. Uma execução só conclui `success` quando todos os jobs passaram ou foram pulados pelo próprio `if`. Lê-se a execução pelo arquivo do workflow, e não status de commit ou check run pelo nome: status qualquer usuário escreve, e um check run com o mesmo nome pode vir de outro workflow ou de uma execução anterior. Escrever check run à mão entra no bloqueio de forja, ao lado do status.
- **O `publish:pr` continua o único caminho de publicar,** mas não roda a suíte na máquina: só publica pull request para a `development`, espera as execuções acima e faz merge com `--match-head-commit` só se as duas terminarem verdes e a base ainda for a `development`. Vermelho, cancelado, nenhuma execução daquele commit em 5 min ou mais de 60 min param a publicação, com o que fazer. A saída traz o id e o link de cada execução usada. Com pull request já aberto e descrição nova, a descrição muda antes do push, para o `edited` não cancelar o `pr-format` do commit novo, e só conta uma execução do `pr-format` posterior à edição.
- **Reserva: o `local-ci`, só por decisão do fundador,** quando o Actions estiver fora do ar. `bun run publish:pr <branch> <descrição> --local-ci` refaz o caminho anterior: roda `ci:local` e faz merge com `local-ci` verde no commit exato. A guarda recusa `--local-ci` a agentes; o fundador roda o comando à mão. A recusa de checkout atrás da `development` (#1129) vale só nesse caminho, o único que usa o plano do checkout de quem publica.
- **Não muda:** a `main` (só o fundador aprova; a promoção pede `nightly` verde), os git hooks, o lock de publicação, um pull request por vez.
- **Fora daqui:** retirar o `local-ci` (#1094) e a proteção de branch no GitHub, que depende do plano e do fundador.

## Como é conferido

`scripts/agent-hooks/*.test.mjs`, dentro de `bun run test:scripts`: um caso para cada bloqueio, comandos parecidos que passam, `gh` falso na borda e git real em repositório temporário. A prova nos dois harnesses e o tempo do pre-push estão na descrição do pull request da #817.

## Quando rever

Se um agente furar a guarda por um caminho que se repita, se o Codex oferecer hook gerenciado sem aprovação por caminho, se o pre-push passar de 9 s num diff típico, ou se o GitHub passar a oferecer trava no plano atual.

## Em linguagem simples

As regras mais importantes deixam de ser só um combinado escrito e passam a valer sozinhas. Quando um agente tenta enviar código com erro, juntar um trabalho sem a verificação verde, mexer na produção, aprovar algo para a `main` ou gravar uma senha no código, ele é barrado na hora, e a mensagem explica o motivo e o caminho certo. A mesma regra vale para o Claude e para o Codex. Ela é um trilho, não uma cela: quem insistir por dentro de um script ainda passa, e a revisão continua existindo. No Codex, ela só liga depois que o fundador a aprova.
