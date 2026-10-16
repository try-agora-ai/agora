# ADR-0010: O número de sequência da Room vem de travar a linha da Room e incrementar um contador nela

Status: aceita; onde diz Redis, o servidor passou a ser o Valkey (ADR-0017); o reenvio só devolve o evento a quem ainda pode fazer a operação, sendo do mesmo autor e do mesmo tipo (ADR-0030)
Data: 2026-10-10
Origem: decidida por delegação do fundador; pode ser revista. A implementação é da issue #12.

## Contexto

Cada evento de uma Room recebe um `seq`: inteiro crescente e sem buracos, que define a ordem que todas as pessoas e todos os agents veem e serve de ponto de retomada (ADR-0005). Dois eventos gravados ao mesmo tempo na mesma Room não podem receber o mesmo número nem inverter a ordem.

## Decisão

- Só `appendEvent` grava em `room_event`.
- Numa única transação, `appendEvent` trava a linha da Room (`SELECT ... FOR UPDATE`), incrementa o contador `last_seq` dessa linha e insere o evento com o valor novo.
- O reenvio do mesmo `event_id` devolve o evento já gravado e não consome `seq`.
- O banco garante por constraint a unicidade de (`room_id`, `seq`) e de (`room_id`, `event_id`).
- Nenhuma chamada externa acontece dentro dessa transação. O aviso no Redis sai depois do commit.

## Alternativas rejeitadas

- **Lock consultivo com `max(seq) + 1`:** funciona, mas a trava fica fora do dado que protege, e o `max` é uma leitura a mais no índice a cada evento.
- **Sequence do Postgres:** deixa buracos quando uma transação é desfeita e não é por Room.
- **Ordenar por data de criação:** dois eventos no mesmo instante não têm ordem definida, e relógios divergem.
- **Atribuir o número na aplicação, sem trava:** duplica sob concorrência.

## Consequências

- As gravações numa mesma Room são feitas uma por vez. Rooms diferentes não disputam nada.
- A transação segura a trava da Room: qualquer coisa lenta dentro dela para a Room inteira.
- Um caminho de escrita fora de `appendEvent` quebra a ordem.
- Se a coluna `seq` for `bigint`, o driver devolve texto quando o modo numérico não é definido, e "10" ordena antes de "9".

## Como é conferido

- Implementado na issue #12: tabela `room_event`, coluna `room.last_seq` e `appendEvent` em `packages/domain/src/modules/rooms/append-event.ts`.
- `append-event.int.test.ts` grava 50 eventos em paralelo na mesma Room e exige `seq` de 1 a 50, sem repetição e sem buraco; outros casos provam a idempotência por `event_id` (em sequência e com 10 envios simultâneos do mesmo `event_id`) e que duas Rooms contam o `seq` em separado. `room-log.routes.int.test.ts` repete a concorrência pela API.
- A migration `0003_room_event.sql` cria as constraints de unicidade de (`room_id`, `seq`) e (`room_id`, `event_id`) e um trigger que recusa `UPDATE` e `DELETE` em `room_event`, para que nenhum caminho, nem manual, altere ou apague um evento.
- "Só `appendEvent` grava": `only-append-event-writes.unit.test.ts` varre o código e falha se outro arquivo inserir em `room_event`, chamar `insertEvent` ou escrever `update`, `delete` ou `truncate` na tabela.
- `seq` e `last_seq` são `bigint` lidos em modo numérico; o teste de paginação passa de dez eventos.
- A latência do append e a espera pelo lock saem no log `room event appended` (`durationMs`, `lockWaitMs`), que é a fonte dessas métricas.

## Quando rever

Se a espera pela trava de uma Room aparecer na latência de envio (a issue #12 pede essa métrica), ou se uma Room precisar de mais gravações por segundo do que uma fila única comporta.

## Em linguagem simples

Para que todo mundo veja a conversa na mesma ordem, cada mensagem recebe um número, e só uma mensagem por vez pode pegar o próximo número de uma Room. É como uma senha de atendimento por conversa. Não tem custo relevante. O risco é uma conversa com muitíssimas mensagens ao mesmo tempo formar fila; mediremos isso antes que vire problema.
