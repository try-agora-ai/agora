# ADR-0025: Presença e "digitando" são efêmeros no Valkey, renovados por HTTP e difundidos sem `id`

Status: proposta
Data: 2026-10-15
Origem: #15 (pull request #137)

## Contexto

Cada membro da Room precisa ver quem está presente e quem está escrevendo. Esses estados valem por segundos e não fazem parte da história da Room. O ADR-0005 diz que o SSE só recebe e o HTTP envia, e que o que vai pelo SSE com `id` é o `seq` do log. Faltava decidir onde o estado mora, como ele é renovado, como some e como chega aos outros sem mexer na retomada por `seq`.

## Decisão

- Presença e "digitando" moram só no Valkey, em conjuntos ordenados por Room cuja nota é o instante de expiração de cada entrada, medido por `deps.clock`. Nada vai para o Postgres nem para o log da Room.
- A presença é uma entrada por (Room, pessoa, conexão). A conexão que traz `stream=<uuid>` em `GET /realtime` conta como presença; sem `stream`, só assiste. A pessoa está presente enquanto tiver ao menos uma entrada válida.
- A entrada vale 45 s e é renovada por `POST /realtime/heartbeat`, que o cliente manda a cada 20 s, depois de conferir que a pessoa é membro ativo de cada Room da lista.
- O encerramento limpo apaga a entrada na hora e a sela por 45 s: um heartbeat dessa conexão que chegue depois não a recria. A conferência do selo e a escrita rodam num único script no Valkey, para um encerramento não cair entre as duas. O cliente sorteia um id novo a cada conexão e nunca reaproveita o de uma fechada.
- "Digitando" chega por `POST /realtime/typing`, expira em 5 s e aceita no máximo um sinal a cada 2 s por pessoa e Room; o excedente é descartado e contado no log.
- O canal `room-live:<room_id>` só avisa que algo mudou. Cada stream relê o estado, confere de novo que a pessoa é membro ativo e manda a lista inteira (`room.presence`, `room.typing`), sem `id`, só quando ela difere do último envio daquele stream. A expiração não avisa ninguém; o stream confere num intervalo.
- O cliente considera "digitando" válido só enquanto a conexão está aberta: ao perdê-la, por queda ou reabertura, limpa a indicação, e a conexão nova recomeça de ninguém.

## Alternativas rejeitadas

- **Guardar no Postgres ou como evento da Room:** gravaria no log algo que não é história, a cada 20 s por pessoa, e evento da Room não é apagado.
- **Expiração nativa por chave (`SET … PX`) em vez de conjunto com nota:** os testes não controlariam o tempo, que seria o do servidor do Valkey, e ler quem está presente pediria varrer chaves.
- **Renovar a presença pelo próprio stream, no servidor:** a instância que segura o stream pode morrer sem encerrar; o heartbeat do cliente prova que a aba está viva.
- **Só renovar entradas que já existem (`ZADD XX`):** impediria o heartbeat tardio, mas também a volta da presença depois de o Valkey perder o estado.
- **Mandar presença e "digitando" com `id`:** moveria o `Last-Event-ID`, e a retomada por `seq` do ADR-0005 deixaria de valer.

## Consequências

- Reiniciar o Valkey apaga presença e "digitando"; o heartbeat e o sinal seguintes os reconstroem.
- Cada stream relê o estado a cada aviso e a cada intervalo; com muitas pessoas numa Room, isso cresce com o número de streams.
- Um heartbeat de conexão fechada é aceito pela API, mas não recria a presença.
- Fica proibido escrever presença ou "digitando" fora de `modules/rooms/room-live.ts`.

## Como é conferido

`packages/domain/src/modules/rooms/room-presence.int.test.ts` (duas abas contam como uma, expiração com relógio controlado, heartbeat tardio de conexão fechada, volta depois de o Valkey perder o estado, recusa de não membro, pessoa tirada da Room que deixa de receber, limite de frequência, nada escrito no Postgres), `apps/api/src/routes/presence.sse.int.test.ts` (o formato no stream) e `apps/web/src/lib/realtime.test.ts` (heartbeat por conexão, "digitando" limpo na queda).

## Quando rever

Quando a contagem de entradas de presença crescer sem conexões correspondentes, ou quando uma Room com muitos streams fizer a releitura do estado pesar no Valkey.

## Em linguagem simples

Saber quem está na Room e quem está escrevendo é guardado só na memória rápida do sistema, por segundos, e nunca no histórico. Cada aba avisa a cada 20 segundos que continua aberta; se parar de avisar, a pessoa some em 45 segundos, e se fechar a aba, some na hora. O custo é que, se essa memória reiniciar, a presença some por alguns segundos até o próximo aviso.
