# #299 · Entrada bloqueada, Collection bloqueada e suspensão na Room

Telas da [issue #299](https://github.com/try-agora-ai/agora/issues/299), do épico [#3](https://github.com/try-agora-ai/agora/issues/3), no fluxo do pen.dev (ADR-0028), como as da [#242](../242-room-collections/README.md): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. Decisões da #3 aplicadas: P1, P5, P6, P7 e P10. O código é a #309 e a #310.

**O aceite do fundador está pendente** (#3, P12): cada tela leva no nome "· pending founder approval", e cada componente novo está marcado como proposta no módulo da sua área em `design/spike-pen/lib/`. O código espera só o desenho entrar.

| Arquivo | Telas |
| --- | --- |
| `access.pen` | Add people com quem não acessa todas as Collections da Room (`Missing access`), o pedido enviado (`Access requested`) e a recusa da corrida depois da escolha (`Refused after choosing`) |
| `collections.pen` | O painel Collections do admin (`Admin view`) e de quem não é admin (`Member view`), o diálogo de adicionar (`Add`), os três com o texto novo, e a recusa com quem não tem acesso (`Add refused`) |
| `suspension.pen` | O membro suspenso no painel Members, visto pelo admin e por um membro (`Suspended · Admin view`, `Suspended · Member view`); as linhas na conversa (`Suspended and back`); o que a pessoa suspensa vê: a Room no Work (`Room list`), a Room aberta (`Room open`), o stream que termina com a Room aberta (`Stream ended`) e a General de quem entra no workspace suspenso nela (`General after joining`) |

Os PNG ficam em `png/<tela>.png` (escala 1, 1440 × 900), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Estados da issue e onde estão

| Estado pedido | PNG |
| --- | --- |
| Adicionar pessoa: quem não acessa todas as Collections, desabilitado, com o que falta e "Request access" | `room-add-people-missing-access-…` |
| A confirmação do pedido ("We emailed the Owners") | `room-add-people-access-requested-…` |
| O erro quando a corrida recusa a entrada depois de escolhida | `room-add-people-refused-after-choosing-…` |
| Adicionar Collection: a recusa com a lista de quem não tem acesso, até cinco e "+N", sem o botão de adicionar | `room-collections-add-refused-…` |
| O painel e o diálogo de Collections sem o texto do vazamento | `room-collections-admin-view-…`, `room-collections-member-view-…`, `room-collections-add-…` |
| Membro suspenso no painel Members, visto pelo admin e pelos demais | `room-members-suspended-admin-view-…`, `room-members-suspended-member-view-…` |
| As linhas de sistema da suspensão e do retorno | `room-conversation-suspended-and-back-…` (e a da suspensão nas duas telas do painel) |
| Para a pessoa suspensa: a Room no Work marcada "No access" | `work-no-access-room-list-…` |
| A tela da Room aberta, sem nenhum evento | `work-no-access-room-open-…` |
| O stream que termina com a Room aberta | `work-no-access-stream-ended-…` |
| A General quando a pessoa entra no workspace suspensa nela (P7) | `work-no-access-general-after-joining-…` |

Todos os nomes terminam em `-pending-founder-approval.png`.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                    # a biblioteca, se mudou
$ node design/299-room-access/build.mjs                  # todas as telas, os PNG e os componentes
$ node design/299-room-access/build.mjs suspension       # um arquivo só
$ node design/spike-pen/check-pen.mjs design/299-room-access/*.pen
```

Cada `.pen` tem o seu módulo (`access.mjs`, `collections.mjs`, `suspension.mjs`), com a Room em `room.mjs`; `export.mjs` desenha e exporta, e `build.mjs` só escolhe os alvos. A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## Decisões do desenho (recomendações, à espera do aceite)

1. **Quem não pode entrar continua na lista de Add people**, apagado, com a caixa desligada, uma linha com cadeado dizendo as Collections que faltam ("No access to Sales playbook") e "Request access" à direita. Esconder a pessoa faria o admin achar que ela não está no workspace. Acima da lista, uma linha diz a regra com as Collections da Room ("launch-plan uses Product docs and Sales playbook. Only people with access to both can join."): o admin as vê no painel, então não há o que esconder.
2. **"Request access" manda o email aos Owners e fica na mesma linha** (P6): ela vira "Requested", com `mail-check`, e um aviso no topo do diálogo diz "We emailed the Owners. Bruno Lima can join once they have access to Sales playbook.". O diálogo continua aberto, para o admin seguir adicionando os outros.
3. **A corrida usa o `Submit error` do diálogo** (`docs/DESIGN.md`, "Erro e carregamento"): a nota diz quem não entrou e por quê ("Elisa Prado lost access to Sales playbook, so they weren't added."), a linha da pessoa passa a `Missing access` com "Request access", e quem já entrou sai da seleção, como no código de hoje.
4. **A recusa de uma Collection é um diálogo próprio, depois de escolher e pedir**, porque a lista vem da resposta 409 (E3, `members_without_access`): "Can't add Sales playbook", quantos membros não têm acesso, os cinco primeiros com avatar e nome, "+2 more", e o caminho ("Ask an Owner to give them access in Library → Collections, then add Sales playbook again."). Só "Close": não há o que tentar de novo até alguém ganhar o acesso ou sair da Room. Os suspensos não entram na lista (P1).
5. **O texto novo do painel e do diálogo** diz a regra em vez do vazamento: no painel, "Agents in this Room search these Collections when they answer. Only people with access to all of them can be in the Room."; no diálogo, "Agents in launch-plan will search what you add. Everyone in the Room needs access to it.". As telas sem Collection, de remover e sem acesso nenhum da #242 não mudam e não foram redesenhadas.
6. **O membro suspenso fica no painel Members, apagado e com o selo "Suspended"**, com o papel embaixo (P8: o suspenso continua admin pelo papel). O admin mantém o menu da linha, para removê-lo; quem não é admin vê a mesma linha sem menu.
7. **As linhas de sistema** são "Bruno Lima lost access to Sales playbook and is suspended" (`user-x`) e "Bruno Lima is back" (`user-check`), com o nome inteiro, como as outras linhas da Room.
8. **Para a pessoa suspensa, a Room fica na lista do Work** com cadeado e "No access", e aberta mostra só o nome no cabeçalho, sem os botões dos painéis, sem conversa e sem compositor: "No access" e "You no longer have access to a Collection this Room uses. An Owner can give it back.". Nenhuma Collection é nomeada, nem a que faltou.
9. **Quando o stream termina com a Room aberta** (E5), a conversa some na hora e um aviso diz "Your access to launch-plan changed while you had it open.", para a pessoa entender por que a tela mudou na frente dela. Não aparece banner de reconexão: o stream terminou de propósito. A alternativa, sem o aviso, é a própria tela `Room open` (veja "Precisa da decisão").
10. **A General de quem entra suspenso** (P7) é a mesma tela, com o texto "This Room uses a Collection you don't have access to yet. An Owner can give it to you.", porque a pessoa nunca teve acesso.

## Precisa da decisão do fundador

- **O aviso de `Stream ended`**: recomendo mostrar. A alternativa é a tela `work-no-access-room-open-…`, idêntica sem o aviso.
- **Os termos da interface** ("Suspended", "No access", "Request access", "Requested") seguem P10. Pelo épico, entram no glossário como proposta nos pull requests de código que criam os nomes (#301, #303, #304); este não mexe no glossário.

## Componentes novos (proposta)

| Componente | Variantes (ids) | Módulo | Para quê |
| --- | --- | --- | --- |
| `Room / Candidate row` | `State=Unchecked\|Checked\|Missing access\|Requested` (`candidate-row-unchecked`, …) | `room.mjs` | Uma pessoa do workspace em Add people: caixa, avatar, nome (`-name`), email (`-email`), o que falta (`-missing-text`), "Request access" (`-request`) ou "Requested" (`-requested`) |
| `Room / Member row` | `State=Suspended` (`member-row-suspended`) | `room.mjs` | O membro suspenso no painel Members, com o selo (`-badge`) |
| `Conversation / System line` | `Event=Suspended\|Reinstated` (`system-line-suspended`, `-reinstated`) | `conversation.mjs` | As linhas de `member.suspended` e `member.reinstated` |

`Room / Candidate row` substitui, em Add people, o `Agents / Mention option` com o check à direita que o código usa hoje: a caixa à esquerda segue `Room / Collection option` e `Collections / Person option`. O nome não é "Person option" porque esse já é de `Collections` e o arquivo do código seria o mesmo (`person-option.tsx`). A tela sem acesso, a linha "No access" da lista e a lista de quem não tem acesso são montadas na tela, com variáveis da biblioteca, como o vazio do painel da #242.

## Limites conhecidos

- As telas são de 1440 × 900; nenhuma largura estreita foi desenhada.
- A lista do Work é a barra lateral simplificada das telas da #242, não `Navigation / AppSidebar`; a marca "No access" é montada na tela, e o código a leva para `Navigation / Item`.
- Sem estado de carregamento de "Request access" nem de erro ao enviar o email; vale o padrão do botão (`State=Loading`) e uma nota de erro no diálogo.
- Não há desenho do que os outros membros da General veem quando alguém entra suspenso nela, nem da menção a um suspenso recusada (E5): a issue não pede.
- Os checks de desenho (`check-pen.mjs`, `bun run test:scripts`) conferem tokens, referências e a exportação. Cinco testes em `scripts/design-generators.test.mjs` guardam os estados da issue, no que o gerador desenha e no `.pen` versionado: Add people não deixa escolher quem não tem acesso e oferece "Request access", com a confirmação e a recusa da corrida; a recusa da Collection lista cinco e "+2 more", sem adicionar; nenhuma tela diz o texto do vazamento; o painel marca o suspenso para o admin (com menu) e para o membro (sem menu), e as duas linhas aparecem; e as telas da pessoa suspensa não mostram mensagem, autor, Collection nem compositor, só o nome da Room.
