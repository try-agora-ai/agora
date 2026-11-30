# ADR-0086: O chat pessoal são conversas guardadas no log de eventos como Rooms de tipo `personal`, de um membro só, que só o dono lê; sem menção, quem responde é o Metis, um agent de origem Ágora por workspace; apagar marca a conversa e depois apaga os eventos dela

Status: aceita (2026-11-01); `canPostInConversation`, citada abaixo, não existe: quem posta numa conversa passa por `canSeeRoom` e `canPostMessage`, com a mesma regra de só o dono (#798); participação vigente e histórico na volta ao workspace esclarecidos pelo ADR-0090; um run por vez na conversa pessoal, com mensagens pendentes, emendado pelo ADR-0097; apagar a conversa avisa e oferece apagar a memória pessoal que veio dela (ADR-0111); a conversa pode ser aberta com um agent do catálogo, que a responde no lugar do Metis, emendado pelo ADR-0169
Data: 2026-11-01
Origem: #797 (P0 do chat pessoal, épico #5). Decisões do fundador de 2026-11-01, em comentário no #5, sobre o plano `journeys/slices-metis-personal-chat.md` (D1 a D9). Aplica o ADR-0083 (o Metis no chat pessoal) e o ADR-0082 (K8); abre uma exceção ao ADR-0010 e ao ADR-0024 só para a conversa pessoal apagada.

## Contexto

O épico #5 dá a cada pessoa um lugar privado para conversar com o Metis, fora das Rooms. O Ágora já tem, para as Rooms, o log de eventos com `seq`, tempo real, anexos, runs com streaming, citações, Stop e "Try again", e o modelo de arquitetura já prevê o log "por Room e por chat pessoal". A Dust guarda as conversas numa estrutura à parte, com um agent padrão quando não há menção. Hoje todo run aponta para a versão de um agent do catálogo, e o log da Room e o dado de produto nunca são apagados (ADR-0010, ADR-0024).

## Decisão

- **Guardar (D1).** A conversa pessoal é uma linha de `room` com `kind = 'personal'` (as demais, `kind = 'room'`), com o mesmo log de eventos, `appendEvent`, `seq`, idempotência por `eventId` e SSE. Ela tem um único `room_member`, o dono, e nunca é a Room padrão. Para o produto ela não é uma Room: não tem membros a adicionar, agents da Room, Collections da Room nem arquivamento pelo Owner, e a interface a chama de "conversation". As rotas próprias ficam em `/conversations`; as mensagens e o tempo real reaproveitam as da Room, com a policy da conversa.
- **Só o dono (D9 e privacidade).** `canReadConversation` e `canPostInConversation` aceitam só o dono; qualquer outra pessoa, inclusive o Owner, recebe 404, como se a conversa não existisse. A leitura do Owner (ADR-0031) vale só para `kind = 'room'`. Nenhuma pessoa entra numa conversa pessoal, nem por menção: trabalhar junto é na Room, e levar algo à Room é o rascunho do épico (P7). Toda leitura de Room do produto (listas, busca, sidebar, "All rooms", leitura do Owner, Runs do workspace, decisões do gate, avisos, menções, export, contagens) filtra `kind = 'room'` no repositório, como o filtro de ativos do ADR-0024; a conversa da pessoa só aparece nas leituras dela mesma.
- **Várias conversas (D2).** Cada pessoa tem quantas conversas quiser, listadas da mais recente para a mais antiga, com título que ela renomeia.
- **O Metis responde (D8).** Numa conversa pessoal, a mensagem sem menção cria um run do Metis, com quem pediu = o dono; com um run em trabalho, ela fica pendente e o fim dele responde a todas juntas (ADR-0097). O Metis é um agent de origem Ágora (`origin = 'agora'`), um por workspace, criado na primeira vez que é preciso, com a versão escrita no código (as instruções do Metis e a Skill "Agora help"). Ele não aparece no catálogo, no seletor de menção nem na lista de agents de nenhuma Room, e não é editado nem arquivado pelo Owner. O run do Metis segue o caminho dos runs (`agentVersionId`, limites, Stop, "Try again") e vale o ADR-0083: ele age com as permissões de quem pede e nunca posta numa Room.
- **Limite de uso (D5).** Até 100 mensagens por minuto por pessoa no chat pessoal, somando as conversas dela, contadas no Valkey. A 101ª responde 429 com `Retry-After` e não grava nem cria run. Os limites de passos, tempo e custo do run valem como nas Rooms.
- **O gate vale igual (D6).** A resposta do Metis passa pelo mesmo gate de citações das Rooms, com os itens permitidos = as Collections que a pessoa lê na hora do run. A resposta do chat pessoal segue as regras do Output Checker (ADR-0057), como uma resposta de agent; o rascunho para a Room não vai ao classificador externo (regra do épico #5).
- **Rascunho para a Room (D7).** A publicação de um rascunho compara as origens dele com as Collections da Room, que pelo ADR-0082 são a união das Collections dos agents ativos dela. A aprovação explícita da pessoa (DEC-054) continua permitindo publicar com origem de fora, registrada no log de auditoria. O desenho entra na P7.
- **Apagar (D3), a exceção.** "Delete" marca a conversa como apagada (`deleted_at`), e ela some de toda leitura, inclusive das do dono. Depois, um caminho de exclusão física, separado do produto, apaga os eventos, os runs e os anexos dessa conversa, e o log de auditoria guarda só que houve a exclusão, por quem e quando, sem conteúdo. É a única exceção ao "evento não é alterado nem apagado" (ADR-0010) e ao "nenhum código apaga linha" (ADR-0024): só vale para `kind = 'personal'` já marcada como apagada, e só por esse caminho; para `kind = 'room'`, a trigger do log continua recusando tudo.
- **A entrada do Work (fundador, 2026-11-05).** Abrir o Work (`/`) leva à home do chat pessoal, e não mais à última Room (#108): Rooms abrem por clique ou link direto, e o navegador não guarda mais a última Room. `/rooms/<id da conversa>` digitado à mão vai para `/conversations/<id>`.
- **Retenção (D4).** Na v1, a conversa fica guardada para sempre enquanto o dono não a apaga; nada expira sozinho.
- **Privacidade (ADR-0014).** O conteúdo da conversa (mensagens, títulos, anexos, rascunhos) não vai a log, span nem métrica; o log leva ids, contagens e resultados.

## Alternativas rejeitadas

- **Uma estrutura à parte (`conversation`, `conversation_message`), como a Dust:** sem risco de aparecer como Room, mas refaz o log, o tempo real, os anexos, os runs e as respostas, que as Rooms já têm.
- **Um fio único com o Metis por pessoa:** o contexto só cresce e a pessoa não separa assuntos.
- **Outras pessoas na conversa ao mencioná-las, como na Dust:** a regra de privacidade deixaria de ser "só o dono", e a Room já é o lugar de trabalhar junto.
- **Run sem agent para o Metis:** pede mudar o esquema do run e todo o caminho que lê a versão do agent.
- **Só esconder a conversa apagada, para sempre:** a pessoa pede para apagar algo privado e nada sai do banco; não atende a LGPD.
- **Desligar o gate no chat pessoal, já que ninguém mais vê:** a resposta perderia a garantia das citações que a pessoa tem nas Rooms.
- **Limite de 20 mensagens por minuto (a proposta do plano):** o fundador escolheu o da Dust, 100.

## Consequências

- Mais fácil: o chat pessoal herda das Rooms o tempo real, os anexos, o ditado, o "Write with AI", o streaming, as citações, Stop e "Try again".
- Mais difícil: toda consulta nova sobre `room` precisa do filtro de `kind`; esquecê-lo mostra a conversa de alguém a outra pessoa. O banco cresce sem retenção.
- Proibido: ler uma conversa pessoal de outra pessoa, também como Owner; pôr outra pessoa ou um agent da Room numa conversa pessoal; apagar evento ou linha fora do caminho de exclusão física da conversa pessoal apagada; o Metis aparecer como agent do catálogo ou de uma Room.

## Como é conferido

Ainda não está no código; entra pelas fatias #798 a #806. Os testes previstos:

- #798 (P1): o dono cria, lista, abre, renomeia e apaga; mensagens com idempotência e `seq`. Outra pessoa, o Owner e outro workspace recebem 404 em cada rota da conversa (dois workspaces). A conversa não aparece em nenhuma lista ou busca de Room, na leitura do Owner, nos Runs do workspace nem nos avisos de outra pessoa: um teste por superfície, com uma conversa pessoal no banco. Nenhuma pessoa nem agent entra pela rota de membros ou de agents da Room. Conteúdo fora de log e de telemetria. A trigger do log recusa apagar evento de `kind = 'room'`.
- #799 (P2): mensagem sem menção chama o Metis; o Metis fora do catálogo, do seletor e das Rooms; a 101ª mensagem do minuto recebe 429 sem run.
- #800 (P3): busca só nas Collections que a pessoa lê, com o gate.
- #804 (P7): a regra da D7 e a aprovação no log de auditoria.
- A exclusão física ainda não tem issue: entra numa fatia de manutenção depois da #801.

## Quando rever

Se uma consulta de Room mostrar uma conversa pessoal a outra pessoa, se o fundador quiser compartilhar conversas, se o primeiro cliente pedir prazo de retenção, ou se o custo do Metis pedir um limite menor.

## Em linguagem simples

Cada pessoa tem conversas privadas com o Metis, quantas quiser. Por baixo, cada conversa usa a mesma estrutura das Rooms, o que traz de graça tudo o que as Rooms já fazem, mas só a dona lê, nem o Owner, e ninguém mais entra. Quando ela escreve sem chamar ninguém, quem responde é o Metis, um assistente do próprio Ágora, que só vê o que ela vê. Cada pessoa pode mandar até 100 mensagens por minuto. Apagar uma conversa a tira da tela na hora e, depois, do banco de verdade: é a única coisa no Ágora que se apaga. O risco é alguma lista de Rooms esquecer de esconder as conversas, e por isso cada lista ganha um teste.
