# ADR-0016: Modelo de branches: development e main

Status: proposta
Data: 2026-10-11
Origem: #41 (decisão do fundador durante a revisão dos padrões de código)

## Contexto

Até aqui todo pull request entrava direto na `main`, que era ao mesmo tempo o lugar do trabalho em andamento e a versão apresentável. Com vários agentes abrindo pull requests em paralelo, a `main` muda o tempo todo e não há um ponto estável para mostrar. O plano atual do GitHub não permite proteger branch, então a regra precisa de um check e de disciplina. Branches e worktrees de trabalho já mesclado se acumulam.

## Decisão

- **Duas branches fixas.** `development` é a branch padrão e recebe todo o trabalho. `main` é a versão promovida.
- **Todo trabalho sai de `development`** numa branch curta, `feat/<issue>-<slug>`, `fix/…`, `chore/…`, `docs/…` ou `spike/…`, e volta para `development` por pull request, com revisão independente.
- **A `main` só recebe de `development`**, por pull request, quando um épico fecha ou quando o fundador decide promover. Ninguém envia commit direto para nenhuma das duas.
- **Correção urgente.** Uma branch `hotfix/*` pode abrir pull request para a `main`. A mesma correção entra em `development` por outro pull request, de uma branch curta criada de `development`; a `main` nunca é mesclada de volta.
- **A branch do pull request é apagada no merge** (opção do GitHub, já ligada).
- **`Closes #N` fecha a issue quando o pull request entra em `development`**, que é a branch padrão. A promoção para a `main` não tem issue: a descrição leva `Sem issue associada: <motivo>`. Um `hotfix/*` mesclado só na `main` não fecha a issue; quem fecha é o pull request que leva a correção para `development`.
- **Na promoção, a proteção dos testes e a dependência nova não são conferidas de novo:** cada mudança já passou por elas ao entrar em `development`. Os demais checks rodam.
- **Limpeza.** `pnpm branches:prune` apaga, na máquina de quem roda, as branches locais já mescladas em `development` e os worktrees cuja branch acompanhava uma branch remota que não existe mais. Um workflow semanal relata, numa única issue com a etiqueta `housekeeping`, as branches remotas sem pull request aberto e sem commit há mais de 14 dias. Ele não apaga nada.

## Alternativas rejeitadas

- **Só a `main` (o que havia):** não há versão estável para mostrar enquanto o trabalho entra.
- **Git flow completo, com branches de release:** não há versões paralelas em produção para sustentar; seria cerimônia sem uso.
- **Mesclar a `main` de volta em `development` depois de um hotfix:** cria commits de merge nos dois sentidos e esconde de onde veio cada mudança. A correção entra duas vezes, por dois pull requests pequenos.
- **Proteção de branch do GitHub:** o plano atual não oferece. Fica o check, que avisa, e a regra escrita.
- **Apagar branch remota parada por automação:** o risco de apagar trabalho não mesclado é maior que o custo de ler uma lista por semana.
- **Aceitar pull request para outras branches (pilha de pull requests):** cada issue é um pull request para `development`; uma pilha esconde a ordem de merge e não passa pela revisão independente inteira.

## Consequências

- Há sempre uma versão estável (`main`) e uma em andamento (`development`); a diferença entre as duas é o que está para ser promovido.
- Promover é abrir um pull request de `development` para a `main` e esperar a verificação.
- Um hotfix custa dois pull requests.
- Scripts e documentos que comparavam com `origin/main` passam a comparar com `origin/development`; `pnpm check:pr <arquivo> --base origin/main` confere uma promoção ou um hotfix.
- Fica proibido: pull request de branch de trabalho para a `main`, pull request da `main` para `development`, pull request para qualquer outra branch, e commit direto nas duas fixas (este último não é conferido por máquina).
- O `pnpm branches:prune` só remove o worktree de uma branch que foi enviada com acompanhamento (`git push -u`) e depois apagada no remoto. Branch nunca enviada fica, e worktree com mudança não salva é recusado pelo git.

## Como é conferido

| Regra | Check |
| --- | --- |
| A `main` só recebe `development` ou `hotfix/*`; `development` não recebe a `main`; nenhum pull request vai para outra branch | `scripts/check-branch-flow.mjs` (com teste), primeiro passo do job "Branches, description, tests, dependencies and commits" do workflow "Pull request format" |
| CI nas duas branches | `.github/workflows/ci.yml` roda em todo pull request e em `push` para `development` e `main` |
| Limpeza local | `pnpm branches:prune` (`scripts/prune-branches.mjs`; a decisão do que apagar tem teste) |
| Relatório semanal | workflow "Stale branches report" (`.github/workflows/stale-branches.yml` e `scripts/report-stale-branches.mjs`, com teste da seleção e do texto). **Ainda não executado no GitHub:** workflow agendado só roda a partir da branch padrão, depois do merge |
| Branch apagada no merge; `development` como branch padrão | configuração do repositório no GitHub, feita à mão |
| Ninguém envia direto para `development` nem para a `main`; só se faz merge com a verificação verde | só disciplina e revisão: o plano do GitHub não permite proteger a branch |

## Quando rever

- O plano do GitHub passa a permitir proteção de branch: os checks viram obrigatórios e o envio direto é bloqueado.
- A promoção para a `main` passa a acontecer a cada pull request: as duas branches viraram uma só, e uma delas sobra.
- O relatório semanal lista as mesmas branches três semanas seguidas.
- Um hotfix diverge entre a `main` e `development`.

## Em linguagem simples

Passamos a ter duas linhas do código. Uma, chamada `development`, é onde todo o trabalho do dia a dia entra, depois de revisado. A outra, `main`, é a versão que você pode mostrar: ela só muda quando você decide promover o que está em `development`, normalmente quando uma etapa fecha. Um programa recusa o pull request que tenta entrar na `main` por outro caminho. Para a casa não encher de sobras, a branch de cada pull request é apagada quando ele entra, um comando limpa as cópias locais e, toda semana, você recebe uma lista das branches esquecidas, sem que nada seja apagado sozinho. O custo é um passo a mais para publicar (a promoção) e dois pull requests quando houver uma correção urgente. O risco é que o GitHub, no plano atual, não impede alguém de enviar direto para as duas linhas: isso continua valendo pela regra escrita.
