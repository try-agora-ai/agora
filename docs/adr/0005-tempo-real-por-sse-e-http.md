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

- **Ainda não implementado.** `apps/api` não tem endpoint SSE nem publica avisos no Redis. Entra com a issue #13, depois da #12.
- As regras de implementação estão em `.agents/skills/arquitetura/references/sse.md`.
- Quando entrar, a conferência é o teste de integração da issue #13: reconexão sem perda nem duplicata, com duas instâncias e com o aviso do Redis perdido.

## Quando rever

Se aparecer uma funcionalidade bidirecional de baixa latência (cursor compartilhado, voz), ou se o número de conexões abertas por instância virar limite.

## Em linguagem simples

As mensagens novas chegam ao navegador por uma conexão que fica aberta só para receber; para enviar, o navegador faz um pedido comum. É o jeito mais simples e o que passa com menos atrito pelas redes de empresas, e o navegador já sabe reconectar e pedir o que perdeu. O custo é escrevermos e mantermos esse trecho nós mesmos. O risco é precisar trocar de técnica se um dia houver recursos como voz.
