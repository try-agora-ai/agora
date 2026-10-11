# Tempo real: SSE e o aviso pelo Redis

Leia ao mexer no endpoint de eventos em tempo real ou na publicação de avisos. O servidor por trás do nome "Redis" é o Valkey (ADR-0017); o Pub/Sub é o mesmo, e a reassinatura depois de uma queda de conexão está provada em `packages/domain/src/platform/redis.int.test.ts`. O navegador recebe por uma conexão SSE e envia por rotas HTTP normais.

## Regras

- O `id:` de todo evento persistido é o `seq` da Room. Ao reconectar, o navegador reenvia esse valor no cabeçalho `Last-Event-ID`, e é dele que a retomada parte.
- Dois nomes, duas coisas: `last_seq` é o contador na linha da Room, de onde o `appendEvent` tira o próximo `seq`; `last_seen_seq` é a posição do cliente, isto é, o valor de `Last-Event-ID`. Não use `last_seq` para o cursor do cliente.
- Evento efêmero (presença, "digitando", indicação de que um agent está escrevendo) sai sem `id`, para não mover o `last_seen_seq`.
- Sem `Last-Event-ID`, o servidor informa o `seq` atual da Room (o `last_seq`) e passa a enviar só o que vier depois; o cliente busca o histórico pelas rotas HTTP paginadas. O stream não manda snapshot nem despeja o histórico.
- Autentique e autorize antes de abrir o stream, respondendo com o erro normal da API. Depois que o stream começa, não existe mais status HTTP para devolver.
- Ordem ao conectar: assinar o canal da Room, depois ler do Postgres o que tem `seq` maior que o `last_seen_seq`, enviar, e só então repassar o que chegou pelo Redis, descartando `seq` já enviado. Na ordem inversa, perde-se o que foi gravado entre a leitura e a assinatura.
- O Redis só avisa `{ roomId, seq }`. Ao receber, leia do Postgres o intervalo que falta. Se o `seq` avisado pular um número, a leitura do banco cobre o buraco; o Pub/Sub entrega no máximo uma vez.
- Uma conexão Redis de assinatura por processo, repartida entre as Rooms. Uma por cliente esgota o Redis.
- O handler não segura conexão do Postgres entre uma leitura e outra.
- Quando a conexão cai (`stream.onAbort`), cancele a assinatura.
- Remoção de membro é um evento do log. Ao ver a própria remoção passar, o handler encerra o stream daquela pessoa.
- Um comentário (linha começando com `:`) a cada 15 segundos, mais ou menos, evita que um proxy derrube a conexão ociosa.
- O callback de `streamSSE` tem `try/catch` e log próprios: o `onError` do app não enxerga erros de dentro do stream.

## Evolução do esquema de eventos

Eventos são gravados uma vez e lidos para sempre. Mudança de formato só por adição: campo novo opcional, tipo de evento novo. Renomear ou remover campo exige um tipo de evento novo, e os leitores continuam aceitando o antigo.
