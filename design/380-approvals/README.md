# #380 · O pedido de aprovação na Room e a marca "Approval needed"

Telas da [issue #380](https://github.com/try-agora-ai/agora/issues/380), do épico [#4](https://github.com/try-agora-ai/agora/issues/4) (passos 2 e 3 da Demonstração), no fluxo do pen.dev (ADR-0028): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. Decisões da #4 aplicadas: P3, P9, P10, P12 e P13. O código é a #391. Os modelos foram a [#299](../299-room-access/README.md) e a [#300](../300-gate-audit/README.md).

**O aceite do fundador está pendente** (#4, P14): cada tela leva no nome "· pending founder approval", o `export.mjs` recusa tela sem a marca, e cada componente novo está marcado como proposta no módulo da sua área em `design/spike-pen/lib/`. O código espera só o desenho entrar.

| Arquivo | Telas |
| --- | --- |
| `conversation.pen` | O cartão do pedido em launch-plan, em cada estado: pendente (`Pending`), o mesmo para o Owner que só lê (`Pending · Owner reading`), o argumento longo dobrado e aberto (`Long argument`, `Long argument · Shown all`), aprovado, executando, feito, falhou, interrompido, não permitido, recusado, expirado, não é mais preciso e a aprovação que chegou depois da expiração (`Approved too late`) |
| `work.pen` | A lista de Rooms do Work com "Approval needed" (`Room list`) |

Os PNG ficam em `png/<tela>.png` (escala 1, 1440 × 900; a `Long argument · Shown all` tem 1240 de altura, para o cartão aberto caber inteiro), e os dos componentes novos da biblioteca em `png/components/` (escala 2).

## Estados da issue e onde estão

| Estado pedido | PNG |
| --- | --- |
| Pendente: o agent, quem pediu o run, a Tool, a operação, cada argumento por inteiro, o prazo, "Approve" e "Decline" | `room-approval-pending-…` |
| Aprovado ("Approved by Bruno Lima") | `room-approval-approved-…` |
| Executando | `room-approval-running-…` |
| Feito | `room-approval-done-…` |
| Falhou | `room-approval-failed-…` |
| Interrompido ("may or may not have happened") | `room-approval-interrupted-…` |
| Não permitido ("No longer allowed in this Room") | `room-approval-not-allowed-…` |
| Recusado ("Declined by Bruno Lima") | `room-approval-declined-…` |
| Expirado ("Expired") | `room-approval-expired-…` |
| Não é mais preciso ("Not needed: Ana Souza stopped Atlas.") | `room-approval-not-needed-…` |
| O mesmo cartão sem botões para o Owner que só lê a Room | `room-approval-pending-owner-reading-…` |
| A decisão recusada por chegar depois da expiração (`approval_expired`) | `room-approval-approved-too-late-…` |
| A marca "Approval needed" na Room da lista do Work | `work-approval-needed-room-list-…` (e a Room aberta, em `room-approval-pending-…`) |
| Argumento longo, cortado com "Show all" | `room-approval-long-argument-…` e, aberto, `room-approval-long-argument-shown-all-…` |

Todos os nomes terminam em `-pending-founder-approval.png`.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                    # a biblioteca, se mudou
$ node design/380-approvals/build.mjs                    # todas as telas, os PNG e os componentes
$ node design/380-approvals/build.mjs conversation       # um arquivo só
$ node design/spike-pen/check-pen.mjs design/380-approvals/*.pen
```

Cada `.pen` tem o seu módulo (`conversation.mjs`, `work.mjs`), com a Room em `room.mjs`; `export.mjs` desenha e exporta, e `build.mjs` só escolhe os alvos. A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## Decisões do desenho (recomendações, à espera do aceite)

1. **O cartão entra na conversa onde o `approval.requested` entrou no log**, alinhado com os balões depois da coluna dos avatares, com 540 de largura, como o balão. Ele fica no log depois da decisão, dizendo quem decidiu e o que aconteceu com a ação; a resposta do agent vem depois dele, como qualquer resposta.
2. **Tudo à vista, para todo membro ativo (P3).** O cabeçalho diz o agent ("Atlas", com o selo Agent, "asks to use a tool") e quem pediu o run ("Asked by Ana Souza at 14:02"); a linha seguinte, a Tool, a operação pelo nome que o servidor dá (`create_issue`, como em Library → Tools, #379) e a conta com que ela age ("as agora-bot@acme.com", P5). Os argumentos vêm um por linha, nome e valor, por inteiro e exatamente como vão ser executados: o valor de uma lista aparece como o servidor o recebe (`["launch", "onboarding"]`), sem formatação que esconda o que vai. Embaixo, "Approving runs this once, exactly as shown." e o prazo.
3. **Argumento longo:** passa de cinco linhas, o valor é dobrado nelas, com "Show all"; aberto, "Show less". O valor continua inteiro no cartão, só escondido; nenhum argumento é resumido nem omitido, e quem aprova pode abrir todos antes.
4. **"Approve" e "Decline"** ficam no rodapé do cartão pendente, à direita, como as ações de um diálogo; Approve é o botão principal. Qualquer membro ativo decide, quem pediu inclusive (P9). Não há diálogo de confirmação: o cartão já é a confirmação, e o pedido é único por `eventId` (#391).
5. **O Owner que lê sem ser membro** vê o cartão inteiro, sem os botões, com "Members of the Room approve or decline. Join to decide." e a barra Read-only da #21 no lugar do compositor. A Room não está na lista dele, então nada a marca.
6. **Um selo por estado, no canto do cabeçalho, e uma linha de estado embaixo:** "Awaiting approval" (Accent, com a borda do cartão na cor primária enquanto pende), "Approved", "Running", "Done", "Failed" e "Interrupted" (Destructive, com a linha em vermelho), "Not allowed", "Declined", "Expired", "Not needed" (Outline). A linha diz quem decidiu e quando, e o que aconteceu: "Approved by Bruno Lima at 14:05 · waiting to run", "· running in Linear…", "· done in Linear at 14:05", "· Linear returned an error, so nothing was done", "· interrupted, so it may or may not have happened in Linear", "· No longer allowed in this Room, so it didn't run"; "Declined by Bruno Lima at 14:05"; "Expired on Oct 26 at 14:02 · no one decided in 24 h"; "Not needed: Ana Souza stopped Atlas.".
7. **Nomes inteiros**, como as outras linhas da Room ("Ana Souza added Bruno Lima"): "Approved by Bruno Lima", não "Approved by Bruno" como no texto da P13.
8. **A aprovação que chega depois da expiração** (P9, `approval_expired`) deixa o cartão em Expired, com uma nota em vermelho só para quem tentou: "Your approval arrived after the request expired, so it wasn't used. Nothing was done.". Os outros membros veem o cartão Expired comum.
9. **Feito não mostra o resultado da operação.** O cartão diz que a ação aconteceu; o que ela devolveu chega à Room pela resposta do agent ("Created PRO-142 in Linear: …"), que passa pelo gate como qualquer resposta.
10. **"Approval needed" na lista do Work** (P12) é uma pílula depois do nome da Room, entre os pontos de trabalho e o "@", em todas as Rooms com pedido pendente, abertas ou não, para todo membro ativo. Ela diz só que há um pedido: nem o agent, nem a Tool, nem a operação, nem quantos. Na Room aberta, as cores se invertem, como o "@" da #91. Ela some com a decisão, ao vivo; sem toast, email ou push.

## Precisa da decisão do fundador

- **Nomes inteiros** no cartão ("Approved by Bruno Lima") em vez do primeiro nome da P13. Recomendo os inteiros, como as outras linhas da Room.
- **A pílula "Approval needed"** na cor primária da barra lateral. A alternativa discreta é o texto sem fundo, como o "No access" da #299; recomendo a pílula, porque é a única marca da lista que pede uma ação.
- **Os termos da interface** ("Approve", "Decline", "Approval needed", "Awaiting approval", "Running", "Not needed") seguem a P13. Pelo épico, entram no glossário como proposta nos pull requests de código que criam os nomes (#386, #388, #391); este não mexe no glossário.

## Componentes novos (proposta)

| Componente | Variantes (ids) | Módulo | Para quê |
| --- | --- | --- | --- |
| `Conversation / Approval card` | `State=Pending\|Approved\|Running\|Done\|Failed\|Interrupted\|Not allowed\|Declined\|Expired\|Not needed\|Too late`, `Viewer=Member`; e `State=Pending, Viewer=Reader` (`approval-card-<estado>-member`, `approval-card-pending-reader`) | `conversation.mjs` | O pedido de aprovação na conversa: o agent, quem pediu (`-requester`), a Tool (`-tool`), a operação (`-name`), a conta (`-account`), a lista de argumentos (`-argument-list`, que a tela troca pela do pedido), o estado (`-state`, um Badge), a linha de estado (`-status-text`), a nota da aprovação tardia (`-late`) e os botões (`-decline`, `-approve`) |
| `Conversation / Approval argument` | `State=Default\|Cut\|Expanded` (`approval-argument-default`, `-cut`, `-expanded`) | `conversation.mjs` | Um argumento: o nome (`-name`), o valor inteiro (`-value`) e, no longo, "Show all" ou "Show less" (`-toggle`) |
| `Navigation / Item` (alterado) | ganha o eixo `Approval=No\|Yes`; as 8 variantes de antes ficam `Approval=No`, com os mesmos ids e o mesmo desenho, e entram 8 com `Approval=Yes` (`nav-item-<estado>[-mentioned][-working]-approval`) | `navigation.mjs` | A pílula "Approval needed" (`-approval`) depois do nome da Room |

O cartão usa `People / Avatar` (Agent), `Controls / Badge` (Agent e os do estado) e `Controls / Button` (Outline e Default). A Room usa `Navigation / AppSidebar` com a lista trocada pela da tela, como a #240.

## Limites conhecidos

- As telas são de 1440 de largura; nenhuma largura estreita foi desenhada.
- Não há desenho do cartão enquanto a decisão está sendo enviada nem do erro ao enviar; vale o padrão do botão (`State=Loading`) e, na falha, uma nota como a da aprovação tardia. O `approval_not_pending` (alguém decidiu antes) mostra o cartão já decidido, sem nota.
- Os estados junto à menção ("Awaiting approval" ao lado de `@Atlas`), a linha "Ana Souza stopped Atlas." e a referência ao pedido na resposta são da #381; aqui o cartão "Not needed" aparece sozinho.
- Com os três sinais e a pílula, o nome da Room fica curto: o código o trunca numa linha (`truncate`); o desenho corta a linha.
- Os checks de desenho (`check-pen.mjs`, `bun run test:scripts`) conferem tokens, referências e a exportação. Seis testes em `scripts/design-generators.test.mjs` guardam os estados da issue, no que o gerador desenha e no `.pen` versionado: cada estado tem a sua tela, a variante e as palavras; o cartão pendente mostra cada argumento inteiro, o agent, quem pediu, a Tool, a operação e a conta; o argumento longo é dobrado com "Show all" sem perder o valor; só o membro tem Approve e Decline; a aprovação tardia é recusada; e a marca do Work diz só "Approval needed". Um teste em `scripts/check-pen.test.mjs` confere que `Navigation / Item` tem todas as combinações de State, Mentioned, Working e Approval.
