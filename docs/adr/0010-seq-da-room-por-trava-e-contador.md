# ADR-0010: O número de sequência da Room vem de travar a linha da Room e incrementar um contador nela

Status: aceita; onde diz Redis, o servidor passou a ser o Valkey (ADR-0017)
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

- **Ainda não implementado.** Não existem as tabelas `room` e `room_event` nem a função `appendEvent`. Entram com a issue #12.
- Quando entrar: o teste de integração da issue #12 grava em paralelo na mesma Room e exige `seq` de 1 a N, sem repetição e sem buraco; outro prova a idempotência por `event_id`. As constraints de unicidade ficam na migration.
- "Só `appendEvent` grava": revisão, até haver uma regra de lint que barre o import da tabela fora do módulo.

## Quando rever

Se a espera pela trava de uma Room aparecer na latência de envio (a issue #12 pede essa métrica), ou se uma Room precisar de mais gravações por segundo do que uma fila única comporta.

## Em linguagem simples

Para que todo mundo veja a conversa na mesma ordem, cada mensagem recebe um número, e só uma mensagem por vez pode pegar o próximo número de uma Room. É como uma senha de atendimento por conversa. Não tem custo relevante. O risco é uma conversa com muitíssimas mensagens ao mesmo tempo formar fila; mediremos isso antes que vire problema.
