# ADR-0005: O tempo real é SSE para receber e HTTP para enviar, com retomada pelo `seq` da Room

Status: aceita; onde diz Redis, o servidor passou a ser o Valkey (ADR-0017)
Data: 2026-10-10
Origem: decisão do fundador sobre a stack. A implementação é da issue #13.

## Contexto

Quem está numa Room precisa ver cada evento assim que ele é gravado e, depois de uma queda de conexão, receber exatamente o que perdeu. O Postgres é a fonte da verdade e cada evento tem um número de sequência por Room (ADR-0010). Muitos clientes estarão atrás de proxies e redes corporativas.

## Decisão

- O navegador recebe por uma conexão SSE (Server-Sent Events) e envia por rotas HTTP normais.
- O `id:` de todo evento persistido é o `seq` da Room. Ao reconectar, o navegador informa o último visto em `Last-Event-ID`, e a retomada parte dele, lendo do Postgres.
- Evento efêmero (presença, "digitando", agent escrevendo) sai sem `id`.
- O Redis só avisa as instâncias de que há evento novo, com `{ roomId, seq }`, depois do commit. Quem recebe lê o conteúdo do Postgres.
- A autenticação e a autorização acontecem antes de abrir o stream.

## Alternativas rejeitadas

- **WebSocket:** bidirecional, mas a retomada, a reconexão e a renovação de autenticação viram protocolo nosso, e o upgrade passa pior por proxies. Fica como saída se surgir necessidade de baixa latência nos dois sentidos.
- **Serviço pronto de tempo real (Ably, Pusher):** custo por conexão e por mensagem, e o conteúdo das Rooms passaria por um terceiro.
- **Um objeto por Room fora do Postgres (PartyKit, Durable Objects):** tira do Postgres o papel de escritor único.
- **Sincronização de dados (ElectricSQL, Zero):** mais um serviço e outro modelo de dados no cliente.

## Consequências

- O envio é uma requisição comum: validada, idempotente pelo `event_id` e rastreável.
- O servidor mantém código próprio de stream: batimento a cada 15 segundos, encerramento quando a pessoa deixa de ser membro, uma só conexão de assinatura no Redis por processo.
- Perder um aviso do Redis não perde evento: o buraco no `seq` é coberto pela leitura do banco.
- Sinais muito frequentes do cliente para o servidor custam uma requisição cada.

## Como é conferido

- Implementado na issue #13: `GET /realtime` em `apps/api/src/routes/realtime.routes.ts`, o caso de uso `followRoom` e o aviso `announceRoomEvent`, que o `appendEvent` chama depois do commit, em `packages/domain/src/modules/rooms/`.
- Como o SSE só leva dados do servidor, o `subscribe(room_id, last_seen_seq?)` vai no pedido que abre a conexão: `room=<room_id>[:<last_seen_seq>]`, uma vez por Room. Uma conexão por aba acompanha várias Rooms; mudar o conjunto reabre a conexão com as posições atuais. O `Last-Event-ID` vale quando a conexão acompanha uma Room só, porque o `seq` de uma Room não diz nada sobre a outra.
- A pessoa precisa ser membro ativo antes de o stream abrir (senão, 404) e de novo antes de cada entrega: quem sai da Room deixa de receber no evento seguinte e recebe `room.ended`.
- `realtime.sse.int.test.ts` prova a reconexão sem perda nem duplicata (com `Last-Event-ID` e com 50 mensagens gravadas durante a queda), o fan-out entre duas instâncias, o aviso perdido coberto pelo seguinte, a recusa sem sessão e sem ser membro, o corte, o batimento e o encerramento. `append-event.int.test.ts` prova que o aviso sai só depois do commit e que uma transação desfeita não avisa.
- Presença e "digitando" (issue #15): a conexão que traz `stream=<uuid>` na consulta conta como presença da pessoa em cada Room, numa entrada por (Room, pessoa, conexão) no Valkey com expiração de 45 s, renovada pelo `POST /realtime/heartbeat` a cada 20 s e apagada no encerramento limpo. "Digitando" chega por `POST /realtime/typing`, expira em 5 s e aceita um sinal a cada 2 s por pessoa e Room. Os dois saem sem `id` (`room.presence` e `room.typing`), sempre com a lista inteira, e só quando mudam; nada vai para o Postgres. `room-presence.int.test.ts` e `presence.sse.int.test.ts` provam duas abas contando como uma, a expiração com relógio controlado, a volta depois de o Valkey perder o estado, a recusa de não membro, o limite de frequência e a ausência de escrita no Postgres.
- As regras de implementação estão em `.agents/skills/arquitetura/references/sse.md`.

## Quando rever

Se aparecer uma funcionalidade bidirecional de baixa latência (cursor compartilhado, voz), ou se o número de conexões abertas por instância virar limite.

## Em linguagem simples

As mensagens novas chegam ao navegador por uma conexão que fica aberta só para receber; para enviar, o navegador faz um pedido comum. É o jeito mais simples e o que passa com menos atrito pelas redes de empresas, e o navegador já sabe reconectar e pedir o que perdeu. O custo é escrevermos e mantermos esse trecho nós mesmos. O risco é precisar trocar de técnica se um dia houver recursos como voz.
