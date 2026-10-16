# #138 · Painel Members da Room e linhas de sistema

Telas da [issue #138](https://github.com/try-agora-ai/agora/issues/138), desenhadas no piloto do pen.dev como as da [#123](../123-members/README.md): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, e revisados pelos PNG no pull request. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md). O código que segue este desenho é a #139.

| Arquivo | Telas |
| --- | --- |
| `members-panel.pen` | O painel Members aberto ao lado da conversa: visão do admin e do membro comum, o menu de cada linha (membro, outro admin, a própria linha do admin, a do membro comum), o último admin com as ações desligadas e o motivo, os Alerts de remover (padrão e enviando) e de sair (padrão e recusado), e a falha ao mudar o papel |
| `conversation.pen` | A conversa com as cinco linhas de sistema (adicionado, removido, saiu, promovido, rebaixado) e a linha "digitando" com uma, duas e três ou mais pessoas |

A presença aparece nas duas: o ponto no avatar da lista de membros e os avatares de quem está com a Room aberta no cabeçalho, antes do botão Members.

Os PNG ficam em `png/<tela>.png` (escala 1), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs              # a biblioteca, se mudou
$ node design/members-panel/build.mjs              # todas as telas, os PNG e os componentes
$ node design/members-panel/build.mjs conversation # um arquivo só
$ node design/spike-pen/check-pen.mjs design/members-panel/*.pen
```

`build.mjs` escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` e a do check em `logs/check.txt`.

## Componentes novos (proposta)

Entraram em `build-lib.mjs`, com o nome pelo que são:

| Componente | Variantes | Para quê |
| --- | --- | --- |
| `People / Avatar` | eixo novo `Presence=None\|Online` (`Kind=Person, Presence=Online`) | O ponto de presença: um círculo de 10 px no canto do avatar, com anel da cor do fundo |
| `Room / Member row` | `State=Default\|Active` | Uma pessoa do painel: avatar, nome, papel e o menu; sem ações, o menu fica desligado |
| `Work / Side panel header` | `Active=Members` | A aba do painel aberto e o botão de fechar, como no Figma |
| `Conversation / System line` | `Event=Added\|Removed\|Left\|Promoted\|Demoted` | A linha discreta de uma mudança de membros, com o ícone do tipo de mudança |
| `Conversation / Typing line` | `Count=One\|Two\|Many` | Quem está escrevendo, no padrão da `Conversation / Working line` (Inline): os pontos, os nomes em Medium e o resto em muted |

O menu de cada linha usa `Overlay / Menu item` e os Alerts usam `Overlay / Dialog` (Kind=Alert, Size=Small), ambos da #123.

## Regras do desenho

- **Quem vê o quê.** O admin vê "Add people" e um menu em toda linha: "Make admin" num membro, "Remove admin role" num admin (inclusive em si), "Remove from Room" em outra pessoa e "Leave Room" na própria linha. O membro comum só vê a lista e o menu da própria linha, com "Leave Room". É o que o código da #14 já faz (`actionsFor` em `room-members-panel.tsx`).
- **Confirmação.** Remover e sair pedem o Alert; promover e rebaixar acontecem na hora, como hoje. A falha de promover ou rebaixar aparece num `Feedback / Notice` de erro no topo do painel.
- **O último admin.** As ações que deixariam a Room sem admin aparecem desligadas, com o motivo no próprio menu (o padrão da #123 para o último Owner). Se o servidor recusar mesmo assim (outro admin saiu ao mesmo tempo), o Alert fica aberto em `State=Submit error` com o motivo.
- **"Digitando".** Uma pessoa: "Carla Dias is typing…"; duas: "Bruno Lima and Carla Dias are typing…"; três ou mais: os dois primeiros nomes e quantos faltam, "Bruno Lima, Carla Dias and 2 others are typing…", para a linha nunca quebrar.
- **Presença.** Só pessoas: um agent nunca aparece online (#15). O cabeçalho mostra quem mais está com a Room aberta; a própria pessoa não aparece ali, mas tem o ponto na própria linha do painel.

## Limites conhecidos

- O ponto de presença usa `color/primary`: não há token de "online" (verde) no CSS. Um token novo muda `apps/web/src/index.css`, que é código; fica para a decisão do fundador.
- Os pontos de `Working dots` estão congelados em três passos da pulsação (opacidade 1, 0,6 e 0,3), porque o `.pen` não tem animação.
- Sem agents na Room ainda (#17): a linha de agent no painel e as linhas de sistema de agent ficam para quando eles existirem.
- Como na #123: sem sombra (o fundo escurecido é `color/foreground` com opacidade 0,5), e tipografia e larguras literais.
