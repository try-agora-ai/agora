# Roteiro de quem reparte o trabalho entre agentes

Para o agente que divide uma tarefa entre outros agentes, pede a revisão independente e limpa o que ficou. As regras de sempre continuam em [`AGENTS.md`](../AGENTS.md); o que o revisor confere está em [`REVIEW.md`](REVIEW.md). Aqui fica só o como.

## Quando repartir

Reparta quando as partes não dependem uma da outra: issues diferentes, ou pesquisa e leitura que podem correr ao lado da implementação. Não reparta uma issue só entre dois autores, nem delegue decisão de produto: essa vai ao fundador, como pergunta fechada com recomendação.

- **Um agente, uma issue, um worktree.** Cada autor trabalha num worktree próprio, ao lado do repositório: `git worktree add ../agora-wt-<slug> -b <tipo>/<issue>-<slug> origin/development`. Dois agentes nunca editam o mesmo worktree.
- **A infraestrutura é uma só.** O `compose.yaml` tem nome fixo (`agora`), então todos os worktrees usam o mesmo Postgres e o mesmo Valkey. Quem reparte sobe com `pnpm infra:up` uma vez; os outros não sobem nem derrubam.
- **O pedido ao outro agente se basta.** Ele não vê a sua conversa. Diga a issue, o worktree, o que já foi descartado e o que deve voltar (o pull request aberto, ou a resposta a uma pergunta). Não cole a sua conclusão num pedido de conferência: quem recebe uma hipótese tende a confirmá-la.

## Trabalho à vista

O fundador acompanha os agentes pelo herdr. Um subagente interno da ferramenta (o que roda dentro da sua própria sessão) não aparece lá.

- **Em painel do herdr:** todo agente que edita código, que revisa um pull request ou que vai trabalhar por mais de alguns minutos.
- **Subagente interno:** só busca e leitura curtas, sem edição.
- **Fora do herdr** (`HERDR_ENV` diferente de `1`, sessão na nuvem): não há painel. Use o subagente interno e diga, na resposta, que agentes você abriu e para quê.

Abra o painel ao lado do seu, sem roubar o foco, com um nome que diga o papel e a issue. O `--current` divide o seu painel, e não o que estiver em foco, que pode ser o de outro projeto:

```sh
herdr pane split --current --direction right --no-focus --cwd ../agora-wt-<slug>   # devolve o pane_id
herdr agent start autor-123 --kind claude --pane <pane_id>
herdr agent prompt autor-123 "<pedido>" --wait --timeout 1800000
herdr agent read autor-123 --source recent-unwrapped --lines 120
```

Guarde o `pane_id` que o `pane split` devolve: é ele que você fecha no fim. `--kind codex` abre o Codex. Se o agente parar numa pergunta (`blocked`), leia o painel antes de responder. Os comandos são os do herdr 0.9 e variam com a versão; confira em `herdr agent --help` e `herdr pane --help`.
## Revisão independente pelo Codex

O revisor é de outro modelo que o autor: o que o Claude escreveu, o Codex revisa; o que o Codex escreveu, o Claude revisa. Contexto limpo quer dizer que o revisor recebe o número do pull request e o `REVIEW.md`, e não recebe o resumo, a conversa nem a opinião do autor.

1. O autor abre o pull request com `pnpm check:pr` passando e o CI verde. Com o CI vermelho não há o que revisar.
2. Quem reparte cria um worktree só para a revisão, porque o revisor muta o código para testar os testes: `git worktree add --detach ../agora-wt-review-<pr> origin/<branch>`.
3. O Codex é aberto nesse worktree, num painel do herdr (seção acima), com este pedido e mais nada: `Revise o pull request #<pr> seguindo docs/REVIEW.md, do começo ao fim. Não corrija nada: devolva os achados no formato pedido lá.` Fora do herdr, o mesmo pedido vai por `codex exec --sandbox workspace-write --cd ../agora-wt-review-<pr> "<pedido>"`: o revisor precisa escrever no worktree para mutar o código. `codex review --base` não aceita pedido próprio, e o plugin do Codex no Claude Code (`/codex:review`, `/codex:adversarial-review`) roda só em leitura, então nenhum dos dois cumpre o `REVIEW.md` inteiro.
4. O revisor não corrige e não faz commit. Os achados vão para a seção "Revisão independente" da descrição, cada um com o que foi feito.
5. O autor corrige os achados que bloqueiam. O revisor confere de novo só o que mudou. Se os dois discordarem sobre um achado, ele vai para "Precisa da sua decisão".

## Limpeza

Você desfaz o que abriu e não toca no que não abriu. Ao terminar a tarefa, e antes de dizer que terminou:

| O que ficou | Como desfazer |
| --- | --- |
| Processos que você iniciou (`pnpm dev`, watchers, servidores de teste) | Encerre. `pnpm infra:down` só quem subiu, e só se nenhum outro agente estiver usando |
| Painéis do herdr que você abriu | `herdr pane close <pane_id>`, depois de ler o resultado. Nunca feche painel que não é seu |
| Tarefas do Codex em segundo plano | Confira em `/codex:status`, no Claude Code; cancele a que não terminou e não serve mais |
| Mutações da revisão, `console.log`, scripts e arquivos de rascunho | Desfaça. `git status` no worktree mostra só o que é do pull request |
| Worktree da revisão | `git worktree remove ../agora-wt-review-<pr>` |
| Worktree e branch de trabalho, depois do merge | `pnpm branches:prune --dry-run`, e sem a opção se o plano estiver certo (ADR-0016) |
| `git stash` que você criou | Aplique ou descarte; não deixe para depois |

Worktree com mudança não salva e branch nunca enviada não são removidos à força: se não for seu, ou se você não souber de quem é, deixe e relate.

Na resposta final, diga o que foi limpo e o que ficou de propósito, com o motivo.
