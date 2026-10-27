# ADR-0005: O tempo real é SSE para receber e HTTP para enviar, com retomada pelo `seq` da Room

Status: aceita; onde diz Redis, o servidor passou a ser o Valkey (ADR-0017); emendada pela #517 (um leitor por Room em cada instância) e pela #519 (troca planejada de conexão)
Data: 2026-10-10
Origem: decisão do fundador sobre a stack. A implementação é da issue #13. Emendado pela #517 (2026-10-26) nas Consequências e no Como é conferido; a decisão não muda.

## Contexto

Quem está numa Room precisa ver cada evento assim que ele é gravado e, depois de uma queda de conexão, receber exatamente o que perdeu. O Postgres é a fonte da verdade e cada evento tem um número de sequência por Room (ADR-0010). Muitos clientes estarão atrás de proxies e redes corporativas.

## Decisão

- O navegador recebe por uma conexão SSE (Server-Sent Events) e envia por rotas HTTP normais.
- O `id:` de todo evento persistido é o `seq` da Room. Ao reconectar, o navegador informa o último visto em `Last-Event-ID`, e a retomada parte dele, lendo do Postgres.
- Evento efêmero (presença, "digitando", agent escrevendo) sai sem `id`.
- O Redis só avisa as instâncias de que há evento novo, com `{ roomId, seq }`, depois do commit. Quem recebe lê o conteúdo do Postgres.
- A autenticação e a autorização acontecem antes de abrir o stream.
- Ao atingir os 10 minutos de vida, o servidor manda `reconnect`, com `{ reason: "lifetime" }`, efêmero e sem `id`. Continua entregando por até mais 1 s, antes do corte de 15 minutos do proxy (ADR-0021). A web abre imediatamente a substituta com um `stream` novo e a posição de cada Room; só fecha a antiga ao receber `ready`. Durante a sobreposição, descarta `seq` já entregue por Room, mantém o estado online e não limpa presença nem "digitando". O `ready` traz o snapshot completo de presença e "digitando" por Room, inclusive listas vazias. Ao promover a substituta, a web substitui o estado efêmero anterior pelo snapshot; frames atrasados da antiga são ignorados. O snapshot também é a base para detectar expirações depois do `ready`. Para clientes que só ouvem `room.presence` e `room.typing`, o estado inicial não vazio continua sendo enviado nesses frames. Uma falha real continua com espera de 1 s, dobrando até 30 s. Se a substituta falhar, encerra as duas e segue a mesma espera.

## Alternativas rejeitadas

- **WebSocket:** bidirecional, mas a retomada, a reconexão e a renovação de autenticação viram protocolo nosso, e o upgrade passa pior por proxies. Fica como saída se surgir necessidade de baixa latência nos dois sentidos.
- **Serviço pronto de tempo real (Ably, Pusher):** custo por conexão e por mensagem, e o conteúdo das Rooms passaria por um terceiro.
- **Um objeto por Room fora do Postgres (PartyKit, Durable Objects):** tira do Postgres o papel de escritor único.
- **Sincronização de dados (ElectricSQL, Zero):** mais um serviço e outro modelo de dados no cliente.

## Consequências

- O envio é uma requisição comum: validada, idempotente pelo `event_id` e rastreável.
- O servidor mantém código próprio de stream: batimento a cada 15 segundos, encerramento quando a pessoa deixa de ser membro, uma só conexão de assinatura no Redis por processo.
- Perder um aviso do Redis não perde evento: o buraco no `seq` é coberto pela leitura do banco.
- Ler do Postgres a cada aviso custaria uma leitura por stream: com 50 pessoas olhando a Room, pelo menos 100 transações por mensagem no mesmo pool (laboratório de latência de 2026-10-26). Por isso, em cada instância, um leitor por Room (`createRoomReaders`, um por processo, em `Deps`) junta os streams que pedem a página depois do mesmo `seq` no mesmo instante: uma transação `repeatable read`, a página lida uma vez e a pertença de todos numa consulta, cada pessoa decidida pela própria regra do `policy` (#517). A chave é o workspace, a Room e o `seq`; um stream em replay ou atrasado pede sozinho, do mesmo jeito, até alcançar. A página menor que o limite encerra a leitura, sem a ida vazia para confirmar o fim: o que for gravado depois é avisado. A entrega continua por stream, e o navegador que não lê segura só o próprio.
- Sinais muito frequentes do cliente para o servidor custam uma requisição cada.

## Como é conferido

- Implementado na issue #13: `GET /realtime` em `apps/api/src/routes/realtime.routes.ts`, o caso de uso `followRoom` e o aviso `announceRoomEvent`, que o `appendEvent` chama depois do commit, em `packages/domain/src/modules/rooms/`.
- Como o SSE só leva dados do servidor, o `subscribe(room_id, last_seen_seq?)` vai no pedido que abre a conexão: `room=<room_id>[:<last_seen_seq>]`, uma vez por Room. Uma conexão por aba acompanha várias Rooms; mudar o conjunto reabre a conexão com as posições atuais. O `Last-Event-ID` vale quando a conexão acompanha uma Room só, porque o `seq` de uma Room não diz nada sobre a outra.
- A pessoa precisa ser membro ativo antes de o stream abrir (senão, 404) e de novo antes de cada entrega: quem sai da Room deixa de receber no evento seguinte e recebe `room.ended`.
- O leitor por Room (#517) está em `packages/domain/src/modules/rooms/room-readers.ts`. `follow-room-fanout.int.test.ts` prova que 50 streams de uma Room custam no máximo 52 consultas ao Postgres por mensagem entregue (contadas pelo driver), que o corte da suspensão e da remoção vale para cada pessoa numa leitura repartida e no meio de um replay, que o Owner leitor recebe sem entrar na presença, que um stream de outro workspace nunca entra na leitura, que dois cursores diferentes recebem cada um tudo, na ordem e uma vez, e que um stream parado não segura os outros. O log `room page read` diz quantos streams cada leitura serviu, sem a Room nem o workspace.
- `realtime.sse.int.test.ts` prova a reconexão sem perda nem duplicata (com `Last-Event-ID` e com 50 mensagens gravadas durante a queda), o fan-out entre duas instâncias, o aviso perdido coberto pelo seguinte, a recusa sem sessão e sem ser membro, o corte, o batimento e o encerramento. `append-event.int.test.ts` prova que o aviso sai só depois do commit e que uma transação desfeita não avisa.
- A #519 acrescenta o aviso e a troca planejada. `realtime.sse.int.test.ts` confere o aviso sem `id`, o log e o encerramento limitado de clientes que o ignoram; `presence.sse.int.test.ts` grava mensagens durante a troca e prova que a sobreposição não retira a pessoa da lista dos outros; `realtime.test.ts` confere troca imediata, deduplicação, estado preservado, callbacks atrasados, falha da substituta e limpeza. `realtime stream rotating` marca o início planejado; `realtime stream closed` usa `handoff` quando o cliente fecha após o aviso, `lifetime` quando esgota a tolerância, e mantém os motivos das falhas.
- As regras de implementação estão em `.agents/skills/arquitetura/references/sse.md`.

## Quando rever

Se aparecer uma funcionalidade bidirecional de baixa latência (cursor compartilhado, voz), ou se o número de conexões abertas por instância virar limite.

## Em linguagem simples

As mensagens novas chegam ao navegador por uma conexão que fica aberta só para receber; para enviar, o navegador faz um pedido comum. É o jeito mais simples e o que passa com menos atrito pelas redes de empresas, e o navegador já sabe reconectar e pedir o que perdeu. O custo é escrevermos e mantermos esse trecho nós mesmos. O risco é precisar trocar de técnica se um dia houver recursos como voz.
