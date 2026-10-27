# Tempo real: SSE e o aviso pelo Redis

Leia ao mexer no endpoint de eventos em tempo real ou na publicação de avisos. O servidor por trás do nome "Redis" é o Valkey (ADR-0017); o Pub/Sub é o mesmo, e a reassinatura depois de uma queda de conexão está provada em `packages/domain/src/platform/redis.int.test.ts`. O navegador recebe por uma conexão SSE e envia por rotas HTTP normais.

## Regras

- O endpoint é `GET /realtime` (`apps/api/src/routes/realtime.routes.ts`), uma conexão por aba. Cada Room acompanhada vai na consulta, `room=<room_id>[:<last_seen_seq>]`; o caso de uso é `followRoom`, em `packages/domain/src/modules/rooms/follow-room.ts`.
- O `id:` de todo evento persistido é o `seq` da Room. Ao reconectar, o navegador reenvia esse valor no cabeçalho `Last-Event-ID`, e é dele que a retomada parte quando a conexão acompanha uma Room só; com várias, a posição de cada uma vai na consulta.
- Dois nomes, duas coisas: `last_seq` é o contador na linha da Room, de onde o `appendEvent` tira o próximo `seq`; `last_seen_seq` é a posição do cliente, isto é, o valor de `Last-Event-ID`. Não use `last_seq` para o cursor do cliente.
- Evento efêmero (presença, "digitando", indicação de que um agent está escrevendo) sai sem `id`, para não mover o `last_seen_seq`.
- Presença e "digitando" (`modules/rooms/room-live.ts`) ficam só no Redis, em conjuntos com a expiração de cada entrada medida por `deps.clock`; o canal `room-live:<room_id>` só avisa que algo mudou, e cada stream relê o estado e manda a lista inteira se ela mudou desde o último envio. Expiração não avisa ninguém: o stream confere num intervalo (`liveCheckMs`). Falha do Redis nesse caminho é registrada e não fecha o stream. O porquê, e o selo que impede um heartbeat tardio de recriar a presença, estão no ADR-0025.
- Sem `Last-Event-ID`, o servidor informa o `seq` atual da Room (o `last_seq`) e passa a enviar só o que vier depois; o cliente busca o histórico pelas rotas HTTP paginadas. O stream não manda snapshot nem despeja o histórico.
- Autentique e autorize antes de abrir o stream, respondendo com o erro normal da API. Depois que o stream começa, não existe mais status HTTP para devolver.
- Ordem ao conectar: assinar o canal da Room, depois ler do Postgres o que tem `seq` maior que o `last_seen_seq`, enviar, e só então repassar o que chegou pelo Redis, descartando `seq` já enviado. Na ordem inversa, perde-se o que foi gravado entre a leitura e a assinatura.
- O Redis só avisa `{ roomId, seq }`, e quem avisa é o `appendEvent`, depois do commit (`announceRoomEvent`). Ao receber, leia do Postgres o intervalo que falta. Se o `seq` avisado pular um número, a leitura do banco cobre o buraco; o Pub/Sub entrega no máximo uma vez.
- O stream não lê o log sozinho: pede a página a `deps.roomReaders` (`modules/rooms/room-readers.ts`, um por processo), que junta numa transação os streams da mesma Room, do mesmo workspace e no mesmo `seq` que pedem no mesmo instante (#517, ADR-0005). A pertença de todos vem numa consulta, mas cada pessoa é decidida por `decideRoomAccess`, com a regra do `policy`, na mesma foto da página; nunca decida uma pessoa pelos fatos de outra nem guarde a permissão entre leituras, que quebra o corte da #304. Um stream em outro `seq` (replay, atraso) pede sozinho pelo mesmo caminho.
- A página menor que o limite (`ROOM_PAGE`) é o fim da leitura; não leia de novo para confirmar. O que for gravado depois chega com o próprio aviso, que liga o `again` do follow.
- Uma conexão Redis de assinatura por processo, repartida entre as Rooms. Uma por cliente esgota o Redis.
- O handler não segura conexão do Postgres entre uma leitura e outra.
- Quando a conexão cai (`stream.onAbort`), cancele a assinatura.
- A permissão é conferida de novo antes de cada entrega, não só na abertura. Quem deixou de ser membro ativo recebe `room.ended` e nada mais daquela Room; a remoção, quando existir, é um evento do log, e o aviso dela já dispara essa conferência.
- Um comentário (linha começando com `:`) a cada 15 segundos evita que um proxy derrube a conexão ociosa, e o servidor fecha o stream aos 10 minutos, antes do corte de 15 do proxy (ADR-0021); o cliente reconecta com o último `seq`.
- O callback de `streamSSE` tem `try/catch` e log próprios: o `onError` do app não enxerga erros de dentro do stream.

## Evolução do esquema de eventos

Eventos são gravados uma vez e lidos para sempre. Mudança de formato só por adição: campo novo opcional, tipo de evento novo. Renomear ou remover campo exige um tipo de evento novo, e os leitores continuam aceitando o antigo.
