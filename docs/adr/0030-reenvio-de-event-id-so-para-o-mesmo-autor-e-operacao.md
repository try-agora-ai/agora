# ADR-0030: O reenvio de um `event_id` só devolve o evento gravado a quem ainda pode fazer a operação, sendo do mesmo autor e do mesmo tipo

Status: proposta
Data: 2026-10-16
Origem: #162, achado pela revisão do pull request #159

## Contexto

O ADR-0010 decidiu que reenviar um `event_id` que a Room já tem devolve o evento gravado, para o reenvio depois de uma resposta perdida não gravar duas vezes. `appendEventIn` procurava o evento logo depois da trava da Room, antes da permissão de quem pede (que vivia na mudança passada por ele), e sem olhar autor nem tipo. Quem tivesse o `event_id` de qualquer evento o recebia de volta por qualquer operação de escrita, contra "quem não pode ver um recurso recebe 404".

## Decisão

- `appendEvent` e `appendEventIn` recebem um passo obrigatório, `authorize`, que roda na mesma transação, sob a trava da Room e antes da busca pelo `event_id`. Ele lê a permissão pelo módulo `policy` (`requireRoomAccess` com a função `canX` da operação). Quem não pode recebe a recusa da operação (`room_not_found`, ou `not_room_admin` a um membro sem o papel), igual a um pedido novo.
- O evento gravado só é devolvido (`resent: true`) quando tem o mesmo autor e o mesmo tipo do pedido. Senão, o pedido é recusado com `event_id_conflict` (409 na API), que não traz o evento.
- A conferência de fora da transação continua nos casos de uso, para recusar quem está fora da Room antes de pedir a trava. A de dentro é a que vale: a permissão pode mudar enquanto o pedido espera a trava (ADR-0026).
- O payload não entra na comparação: o reenvio legítimo depois de uma resposta perdida devolve o evento gravado como está.

Continuam valendo do ADR-0010: o reenvio não consome `seq`, e a unicidade de (`room_id`, `event_id`) é do banco.

## Alternativas rejeitadas

- **Conferir só fora da transação, antes de `appendEvent`:** uma pessoa removida enquanto o pedido espera a trava da Room receberia o evento.
- **Tornar `event_id` único por autor:** pede migration e muda o contrato do log, sem resolver a permissão.
- **Comparar também o payload:** um reenvio com o texto já aparado de outro jeito pelo cliente viraria conflito, e a resposta perdida não seria recuperada.
- **Responder 404 ao conflito:** esconderia do autor legítimo que o `event_id` dele colidiu, e ele repetiria o pedido para sempre.

## Consequências

- Todo chamador novo de `appendEvent` precisa decidir a permissão: sem `authorize`, não compila. `leaveRoomsOfWorkspace` passa um que sempre aceita, porque a permissão já foi decidida sob a trava do workspace e o `event_id` é gerado no servidor.
- Cada escrita lê a participação de quem pede duas vezes (fora e dentro da trava).
- O cliente que recebe `event_id_conflict` reenvia a operação com um `event_id` novo.

## Como é conferido

- `room-members.int.test.ts`: uma pessoa removida recebe `room_not_found` de toda escrita com o `event_id` de uma mensagem; um membro que reenvia o `event_id` de outro tipo ou de outra pessoa recebe `event_id_conflict`; o reenvio legítimo de cada mudança devolve o evento uma vez; uma pessoa removida enquanto o reenvio espera a trava recebe `room_not_found`.
- `room-members.routes.int.test.ts` e `room-log.routes.int.test.ts`: 409 `event_id_conflict` sem o conteúdo do evento, e 404 para quem saiu.

## Quando rever

Se um tipo de evento precisar ser reenviado por outra pessoa (um agent repetindo o envio de outro, por exemplo), ou se o autor de um evento deixar de ser quem pede a escrita.

## Em linguagem simples

Cada mensagem ou mudança enviada leva um código que o aplicativo gera, para que um reenvio depois de uma falha de rede não grave duas vezes. Antes, quem conhecesse o código de qualquer mensagem da Room conseguia lê-la por esse caminho, mesmo usando uma ação que não podia fazer. Agora o reenvio só devolve o que a própria pessoa enviou, e só se ela ainda pode fazer aquilo. Não tem custo relevante.
