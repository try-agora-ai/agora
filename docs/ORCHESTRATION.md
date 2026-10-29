# Roteiro de quem reparte o trabalho entre agentes

Para o agente que divide uma tarefa entre outros agentes, pede a revisão independente e limpa o que ficou. As regras de sempre continuam em [`AGENTS.md`](../AGENTS.md); o que o revisor confere está em [`REVIEW.md`](REVIEW.md). Aqui fica só o como.

## Quando repartir

Reparta quando as partes não dependem uma da outra: issues diferentes, ou pesquisa e leitura que podem correr ao lado da implementação. Não reparta uma issue só entre dois autores, nem delegue decisão de produto: essa vai ao fundador, como pergunta fechada com recomendação.

- **Um agente, uma issue, um worktree.** Cada autor trabalha num worktree próprio, ao lado do repositório: `git worktree add ../agora-wt-<slug> -b <tipo>/<issue>-<slug> origin/development`. Dois agentes nunca editam o mesmo worktree.
- **O worktree novo não roda sozinho.** Antes de entregar um worktree a outro agente, deixe-o pronto: Node 24 (`nvm use`), o Bun de `packageManager`, `bun install --frozen-lockfile`, `node scripts/ensure-env.mjs`, que cria o `.env`, e `bun run worktree:env`, que dá ao worktree portas próprias para a API e a web. Sem o `.env`, o `bun run verify` falha nos testes com `TEST_DATABASE_ADMIN_URL is missing`; sem as portas próprias, o `bun run dev` de dois worktrees disputa a mesma porta.
- **A infraestrutura é compartilhada por padrão.** Depois do `bun run worktree:env`, o worktree usa o Postgres e o Valkey do checkout principal: o `.env` dele aponta para as mesmas portas e para o `compose.yaml` do checkout principal, para o `bun run infra:up` e o `bun run dev` não recriarem os containers de quem já os usa. Nesse modo, ninguém roda `bun run infra:down` de dentro de um worktree.
- **Infraestrutura própria quando o banco não pode ser dividido.** Os testes dividem o Postgres sem problema: cada execução cria bancos com um id só dela e os apaga no fim, então dois worktrees rodam a suíte ao mesmo tempo no Postgres compartilhado. O banco de desenvolvimento, não: é um só, e uma migration aplicada por um worktree vale para todos. Nesse caso, rode `bun run worktree:env --own-infra` e `bun run infra:up`: o worktree ganha Postgres e Valkey num projeto do compose com o nome dele (`agora-wt-<nome>`), em portas livres. `bun run worktree:remove-infra` apaga os containers e o volume do worktree; rode antes de removê-lo ou para voltar ao compartilhado com `bun run worktree:env --shared`, que recusa enquanto a infraestrutura própria existir (num worktree compartilhado, a remoção não faz nada).
- **O pedido ao outro agente se basta.** Ele não vê a sua conversa. Diga a issue, o worktree, o que já foi descartado e o que deve voltar (o pull request aberto, ou a resposta a uma pergunta), e cole as regras da seção "Regras que vão em todo pedido". Não cole a sua conclusão num pedido de conferência: quem recebe uma hipótese tende a confirmá-la.

## Espaço em disco

Todos os agentes dividem o mesmo disco, e o `/tmp` fica nele. Com o disco cheio, nenhum comando grava a saída: a revisão em andamento morre com o arquivo de resposta vazio, e o agente sem espaço tende a "liberar" apagando o que é dos outros.

- **Piso de 15 GB livres.** Confira com `df -h / /tmp` antes de abrir um worktree com infraestrutura própria e depois de cada merge. Abaixo do piso, não abra worktree novo: limpe primeiro.
- **Limpe a cada merge**, como manda a seção "Limpeza": o worktree, a branch e o projeto do compose do pull request que entrou (`bun run worktree:remove-infra` antes de remover o worktree). Isso basta na maioria das vezes.
- **Com o disco cheio:** pare de abrir agentes, limpe só o que é seu (worktrees de pull requests já entregues, os projetos do compose deles, os seus arquivos de `mktemp`) e relate ao fundador quanto ficou livre. Cache de build e imagens do Docker são de todos os projetos da máquina: apagá-los é decisão do fundador.
- **Depois do disco cheio**, procure as respostas que vieram vazias (`test -s <arquivo-da-resposta>` falha) e chame de novo, com o mesmo pedido, cada agente cujo arquivo ficou vazio. Resposta vazia não é aprovação nem entrega.

## Trabalho à vista

O fundador acompanha os agentes pelo Orca, que mostra cada worktree e os terminais abertos nele. Um subagente interno da ferramenta (o que roda dentro da sua própria sessão) não aparece lá.

- **Em terminal do Orca:** todo agente que edita código, que revisa um pull request ou que vai trabalhar por mais de alguns minutos.
- **Subagente interno:** só busca e leitura curtas, sem edição.
- **Fora do Orca** (`ORCA_TERMINAL_HANDLE` vazio, sessão na nuvem): não há terminal para mostrar. Rode o mesmo comando direto e diga, na resposta, que agentes você abriu e para quê.

Um agente não opera a tela de outro. A interface interativa de cada ferramenta faz perguntas (atualizar, confiar em hooks, reiniciar um serviço) que cabem ao fundador, e responder por ele é barrado. O outro agente é chamado **sem interface**, com o pedido inteiro na linha de comando, e o terminal serve para o fundador ver a saída:

```sh
orca terminal create --worktree path:<caminho absoluto do worktree> --title "<papel> #<issue ou pr>" --command "<comando sem interface da seção seguinte>" --json   # devolve o handle
orca terminal read --terminal <handle> --limit 120
```

O worktree criado com `git worktree add` aparece no Orca e aceita o terminal pelo caminho. Guarde o `handle`: é ele que você fecha no fim. O terminal abre com o shell de login da máquina, que pode não estar no Node do `.nvmrc`: comece o comando por `nvm use &&`. Os comandos são os do Orca 1.4 e variam com a versão; confira em `orca terminal --help`.

## Chamar a outra ferramenta sem interface

Vale para qualquer pedido a outro agente (implementar uma issue, revisar, responder uma pergunta) e nos dois sentidos. Rode de dentro do worktree do outro agente, já pronto, e sempre com `< /dev/null`: sem isso o comando pode ficar parado à espera da entrada.

| Quem recebe o pedido | Comando |
| --- | --- |
| Codex | `codex exec --sandbox workspace-write -c sandbox_workspace_write.network_access=true -C <worktree> -o <arquivo-da-resposta> "<pedido>" < /dev/null` |
| Claude Code | `claude -p "<pedido>" --permission-mode acceptEdits --allowedTools "Bash,Read,Edit,Grep,Glob" < /dev/null \| tee <arquivo-da-resposta>` |

- **Por que a rede fica ligada no sandbox do Codex.** Sem ela, o sandbox recusa o que o `bun run verify` precisa: os testes não alcançam o Postgres e o Valkey em `127.0.0.1`, e todo processo filho com saída capturada (`spawnSync` do Node, usado pelos testes de `scripts/`) falha com `EPERM`. A escrita continua limitada ao worktree.
- **O Codex chamando o Claude Code** precisa da mesma opção de rede na própria sessão, senão o `claude -p` não responde.
- **No `claude -p`, o pedido vem antes das opções:** `--allowedTools` aceita uma lista e engole o que vier depois.
- A resposta volta no arquivo. Leia o arquivo; não confie no resumo da tela.
- O arquivo da resposta é criado com `mktemp`, pelo mesmo motivo da primeira regra abaixo.

### Regras que vão em todo pedido

O agente sem interface não pergunta e roda ao lado de outros na mesma máquina. Cole este bloco no pedido, seja ao autor, seja ao revisor:

```text
Arquivo temporário só com `mktemp`: outros agentes usam o mesmo /tmp ao mesmo tempo.
No commit, adicione os arquivos pelo caminho (`git add <caminhos>`): o worktree tem arquivos locais que não são seus, como `.codex/`.
No Docker, mexa só no projeto do compose do seu worktree. `docker system|image|builder|volume prune` e a remoção de recursos de outro projeto apagam o trabalho de todos.
O histórico publicado fica como está: corrija com um commit novo, e envie com `git push` simples.
Antes de abrir ou atualizar o PR, rode em primeiro plano e até o fim `bun install --frozen-lockfile`, `bun run verify:changed` e `bun run check:pr <arquivo>`. Cole o resumo final da verificação na descrição e na resposta. O CI completo fica para o commit final, antes do merge; termine sem nada em segundo plano.
Se o disco encher, pare e diga na resposta; não libere espaço apagando o que não criou.
```

Os incidentes por trás de cada linha: dois autores usaram o mesmo `/tmp/m.bak` e um restaurou o arquivo do outro; `git add -A` versionou a `.codex/` do fundador; um `docker builder prune` apagou 17 GB de cache de todos os projetos; um `filter-branch` com `push --force` reescreveu uma branch publicada; um autor respondeu antes do CI terminar.

## Revisão independente

Quem escreveu não revisa, e o revisor é de outra ferramenta que o autor: o que o Claude Code escreveu, o Codex revisa; o que o Codex escreveu, o Claude Code revisa. Contexto limpo quer dizer que o revisor recebe o número do pull request e o `REVIEW.md`, e não recebe o resumo, a conversa nem a opinião do autor.

1. O autor abre o pull request com a verificação rápida e o `bun run check:pr` passando. O `bun run verify:changed` busca `origin/development` e une o diff da branch, mudanças não commitadas e arquivos novos: roda os checks estáticos do `verify`, o typecheck de tudo, os testes dos pacotes tocados e os passos de scripts, Rust, arquitetura, imagens e specs de e2e afetados. Só documentos não selecionam testes de pacote. Antes de abrir, o autor retira cada regra nova, uma por vez, confirma falha por asserção, desfaz e lista cada mutação e o teste que a pegou na descrição.
2. Quem reparte cria um worktree só para a revisão e a reprodução do relatório de mutação (ADR-0075), e o deixa pronto (seção "Quando repartir"): `git worktree add --detach ../agora-wt-review-<pr> origin/<branch>`.
3. O revisor é chamado sem interface (seção acima), com este pedido e mais nada: `Revise o pull request #<pr> seguindo docs/REVIEW.md, do começo ao fim. Não corrija nada: devolva os achados no formato pedido lá.` O `codex review --base` não aceita pedido próprio, e o plugin do Codex no Claude Code (`/codex:review`, `/codex:adversarial-review`) roda só em leitura: nenhum dos dois cumpre o `REVIEW.md` inteiro.
4. O revisor não corrige e não faz commit. Os achados vão para a seção "Revisão independente" da descrição, cada um com o que foi feito.
5. O autor corrige só os achados que bloqueiam e repete o comando de mutação para provar a correção. Os que não bloqueiam vão para "O que não foi feito", uma linha por achado, sem nova rodada. O worktree da revisão é atualizado (`git fetch` e `git checkout --detach origin/<branch>`) e o revisor recebe: `Segunda rodada da revisão do pull request #<pr>, seguindo docs/REVIEW.md. Confira só os achados bloqueantes entre <commit> e <commit>: confira o relatório de mutação correspondente, diga se cada um foi resolvido e se as correções trouxeram defeito novo.`
6. São no máximo duas rodadas. Achado bloqueante que continua aberto depois da segunda, ou sobre o qual autor e revisor discordam, vai para "Precisa da sua decisão". O risco e o veredito seguem [REVIEW.md](REVIEW.md#profundidade-pelo-risco-do-diff).
7. Se a outra ferramenta não responde (cota esgotada, serviço fora do ar, login vencido), a revisão é feita pela mesma ferramenta do autor, em outra sessão, sem interface, com o pedido do passo 3 e mais nada. A seção "Revisão independente" diz que o revisor foi da mesma ferramenta e cola o erro que a outra devolveu; a resposta final avisa o fundador. Ferramenta que responde, ainda que devagar, não conta como indisponível.

## Antes do merge

- **CI no commit final.** Depois da revisão e da sincronização com `development`, o CI completo roda uma vez no commit final: `bun run verify`, e2e, imagens, Rust e modelo de arquitetura. Ele decide o merge; o autor e o revisor rodam apenas a verificação do seu papel. Com GitHub Actions suspenso por cobrança desde 2026-10-16, quem reparte roda o CI local e registra cada resultado no PR. Só se faz merge com essa execução verde.
- **Quarentena de e2e instável.** Um teste que falha na primeira execução e passa só na nova tentativa em duas execuções entra em quarentena no CI do orquestrador e ganha issue de diagnóstico, com o teste, comandos e traces. Ele roda separado, sem bloquear o merge; não se adiciona `.skip` nem retry ao teste. A issue acompanha a causa e a prova da correção antes de devolvê-lo ao bloqueio de merge. Quarentena não transforma falha de asserção reproduzível do diff em aprovação.
- **O que mudou depois da revisão é conferido.** Se um merge com `development` mudou código do pull request depois da última rodada (conflito resolvido, chamador novo de uma função alterada), chame o revisor de novo só para esse intervalo: `Conferência do merge no pull request #<pr>, seguindo docs/REVIEW.md. Confira só o que mudou entre <commit da última rodada> e <commit do merge>: diga se o merge trouxe defeito novo.` Essa conferência não reabre as duas rodadas: achado bloqueante que ela trouxer volta ao autor e, se ficar aberto, vai para "Precisa da sua decisão". Só dispensa a conferência o merge sem conflito num pull request que não muda código, só documentos. Num pull request que muda código, a conferência é feita mesmo quando o merge toca só arquivos fora dele: um chamador novo, num arquivo que o pull request não toca, passa a usar o código que ele mudou.
- **Número repetido de migration ou de ADR.** Quando dois pull requests abertos criam o mesmo número, quem entra por último renumera, depois de trazer a `development`:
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

A promoção de `development` para a `main` (ADR-0016) leva junto uma retro: o "Retorno sobre as instruções" dos pull requests vira proposta de mudança, em vez de ficar parado na descrição. Quem abre o pull request da promoção faz, antes:

1. **Reúne o retorno.** A data da última promoção sai de `gh pr list --base main --state merged --limit 1 --json mergedAt`; os pull requests desde ela, de `gh pr list --base development --state merged --search "merged:>=<data>" --limit 200 --json number,body`. Fica a seção "Retorno sobre as instruções" de cada um, menos as que dizem "Nada".
2. **Lê as recusas.** As issues das retros anteriores (`gh issue list --state all --search "Retro da promoção in:title"`) registram o que o fundador recusou. Proposta recusada não volta, salvo com fato novo, dito na proposta.
3. **Roda a skill `retro` sobre esse material.** Ela só carrega pelo nome (`/retro`, ou lendo `.agents/skills/retro/SKILL.md`). Cada proposta vira check, regra ou ponteiro, e cita os pull requests de origem.
4. **Abre uma issue** chamada `Retro da promoção de <data>`, no modelo de `docs/agents/issue-tracker.md`, com uma proposta por item. Sem retorno nenhum, a issue não é aberta, e a descrição da promoção diz isso.
5. **Registra a resposta.** O fundador responde a cada proposta na issue; a recusada fica escrita nela, com o motivo, antes de a issue fechar. A aceita vira issue de trabalho.

A descrição do pull request da promoção cita a issue da retro.

## Limpeza

Você desfaz o que abriu e não toca no que não abriu. Ao terminar a tarefa, e antes de dizer que terminou:

| O que ficou | Como desfazer |
| --- | --- |
| Processos que você iniciou (`bun run dev`, watchers, servidores de teste) | Encerre. `bun run infra:down` só quem subiu, e só se nenhum outro agente estiver usando |
| Terminais do Orca que você abriu | `orca terminal close --terminal <handle>`, depois de ler o resultado. Nunca feche terminal que não é seu |
| Chamadas sem interface que ainda rodam | Espere terminar ou encerre o processo; não deixe revisão rodando depois do merge |
| Mutações da revisão, `console.log`, scripts e arquivos de rascunho | Desfaça. `git status` no worktree mostra só o que é do pull request |
| A `.codex/` de um worktree, antes de removê-lo | Se existir, guarde: `mkdir -p ~/.config/agora && cp -a <worktree>/.codex ~/.config/agora/codex-backup-<worktree>`. Ela às vezes tem um `config.toml` que não existe no checkout principal, e a remoção do worktree a apaga (também no `branches:prune`) |
| Worktree da revisão | `git worktree remove ../agora-wt-review-<pr>` |
| Worktree e branch de trabalho, depois do merge | `bun run branches:prune --dry-run`, e sem a opção se o plano estiver certo (ADR-0016) |
| `git stash` que você criou | Aplique ou descarte; não deixe para depois |

Worktree com mudança não salva e branch nunca enviada não são removidos à força: se não for seu, ou se você não souber de quem é, deixe e relate.

Na resposta final, diga o que foi limpo e o que ficou de propósito, com o motivo.
