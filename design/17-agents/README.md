# #17 · Agents na Room e menções

Telas da [issue #17](https://github.com/try-agora-ai/agora/issues/17), desenhadas no pen.dev como as da [#138](../members-panel/README.md) e da [#123](../123-members/README.md): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, e revisados pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

O código veio antes do desenho, na primeira rodada do pull request #164; a revisão pediu o desenho (ADR-0028), e o código foi ajustado a ele. O aceite do fundador fica pendente (decisão de 2026-10-15).

| Arquivo | Telas |
| --- | --- |
| `members-agents.pen` | A seção Agents do painel Members: visão do admin (com "Add agent" e o menu de cada agent), visão do membro comum (sem ações), a Room sem agents, o menu de um agent com "Remove from Room", a confirmação de remover (padrão, enviando e com falha) e a conversa depois de remover |
| `add-agent.pen` | O diálogo "Add agent" (`Overlay / Dialog`, Kind=Form, Size=Medium): nada escolhido, dois escolhidos, enviando, falha, busca sem resultado e todos os agents já na Room |
| `mentions.pen` | A lista do `@` sobre o compositor (com agents e sem nenhum agent na Room), a menção no rascunho, a menção recusada ao enviar, as menções na conversa (a mensagem que menciona quem lê tem destaque próprio) e o "@" das Rooms com menção na barra lateral |

Os PNG ficam em `png/<tela>.png` (escala 1), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs           # a biblioteca, se mudou
$ node design/17-agents/build.mjs               # todas as telas, os PNG e os componentes
$ node design/17-agents/build.mjs mentions      # um arquivo só
$ node design/spike-pen/check-pen.mjs design/17-agents/*.pen
```

`build.mjs` escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` e a do check em `logs/check.txt`.

## Componentes novos (proposta)

Entraram em `build-lib.mjs`, só acrescentados (nenhum componente existente mudou), com o nome pelo que são:

| Componente | Variantes | Código |
| --- | --- | --- |
| `Agents / Agent badge` | `Kind=Agent\|Archived` | `agent-badge.tsx`, `AgentBadge` |
| `Room / Agent row` | `State=Default\|Active`; o selo Archived liga para um agent arquivado | `agent-row.tsx`, `AgentRow` |
| `Agents / Mention option` | `Kind=Agent\|Person`, `State=Default\|Active`; a linha secundária e o check desligados por padrão (o "Add agent" liga os dois) | `mention-option.tsx`, `MentionOption` |
| `Conversation / Mention list` | `State=Default\|No agents` | `mention-list.tsx`, `MentionList` |
| `Conversation / Mention` | `Kind=Agent\|Person`, `Place=Message\|Composer` | o destaque em `room-message.tsx` e `room-composer.tsx` |
| `Conversation / Message bubble` | variante nova `Side=Start, State=Mentions you` | `room-message.tsx`, `mentionsYou` |
| `Room / Composer` | variante nova `State=With mention button` | `room-composer.tsx` |
| `Conversation / System line` | variantes novas `Event=Agent added\|Agent removed` | `system-line.tsx` |
| `Navigation / Room item` | `State=Default\|Selected`, `Mentioned=No\|Yes` | a linha da Room em `work-sidebar.tsx` |

O diálogo usa `Overlay / Dialog` e `Controls / Form field` da #123; o menu usa `Overlay / Menu item`; o painel usa `Room / Member row` e `Work / Side panel header` da #138.

## Regras do desenho

- **Quem vê o quê.** Só o admin vê "Add agent" e o menu de cada agent, com "Remove from Room"; o membro comum vê a lista.
- **Remover.** Pede o Alert "Remove Atlas from launch-plan?", como remover uma pessoa (`docs/DESIGN.md`, "Ação destrutiva", que usa este exemplo). A falha deixa o Alert aberto com o motivo. Removido, a linha "Ana Souza removed Atlas" fica na conversa, e o agent volta pelo "Add agent".
- **Arquivado.** Um agent arquivado no Library continua na Room com o selo Archived e não aparece na lista do `@`.
- **A lista do `@`.** Agents primeiro, depois pessoas; sem agent para mencionar, a primeira linha diz "No agents in this Room yet." (ou "No matching agents." quando a busca não acha nenhum); "View Room members" no pé abre o painel.
- **Destaques.** A menção usa `color/accent` com o nome em `color/accent-foreground` na mensagem; no rascunho, só o fundo `color/accent` atrás do texto. A mensagem que menciona quem lê tem a borda `color/primary`.
- **O "@" na lista de Rooms.** Em `color/sidebar-primary`, depois do nome, até a pessoa abrir a Room.

## Limites conhecidos

- O selo Agent (`color/secondary`) quase some dentro da própria mensagem, que tem o mesmo fundo (`color/message-own`). Fica para a decisão do fundador, junto com o aceite.
- Como na #123 e na #138: sem sombra (o fundo escurecido é `color/foreground` com opacidade 0,5), e tipografia e larguras literais.
- O texto de uma mensagem com menção é desenhado numa linha só (o `.pen` não quebra uma linha com peças de estilos diferentes); no app ele quebra como o resto do texto.
