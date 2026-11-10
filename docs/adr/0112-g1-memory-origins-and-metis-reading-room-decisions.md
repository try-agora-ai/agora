# ADR-0112: O G1 aceita as origens `room_memory` e `personal_memory`, e o Metis lê as decisões das Rooms em que a pessoa é membro ativo no momento do run, com citação

Status: proposta (#983); memória da Room emendada pelo ADR-0116 (admissão, proveniência e citação); regras pessoais preservadas
Data: 2026-11-07
Origem: #983, épico #982 (as fatias #990, #991 e #992 aplicam). Emenda o ADR-0059 (G1); usa o ADR-0082, o ADR-0083, o ADR-0110 e o ADR-0111.

## Contexto

Pelo ADR-0059, `checkRunContext` só aceita no contexto itens de origem `room` (a Room do run) ou `agent_version`; qualquer outro derruba a montagem. A memória da Room (ADR-0110) e a pessoal (ADR-0111) são origens novas. O fundador decidiu que o Metis responde "o que decidimos nas minhas Rooms?" (D7), o que leva ao contexto de um run itens de Rooms que não são a do run. Sem uma regra no G1, ou o contexto recusa tudo, ou aceita tudo.

## Decisão

- **Origem `room_memory`.** Um item da memória da Room entra no contexto (índice ou resultado de `recall_memory`) rotulado com o id do item e o id da Room dele. É aceito:
  - **no run de agent numa Room:** só se a Room do item é a Room do run, o item está `active`, sem conteúdo apagado, a memória da Room está ligada e o `memory_mode` da agent version não é `off`;
  - **no run do Metis na conversa pessoal:** só se a Room do item está no conjunto de Rooms em que quem pediu o run é **membro ativo no momento do run** (`kind = 'room'`, participação `active`, arquivadas inclusive), e o item é `decision` ou `commitment`, `active` e sem conteúdo apagado. A leitura do Owner sem participação (ADR-0031) não conta.
- **Origem `personal_memory`.** Um item pessoal entra rotulado com o id do item e o do dono, e só é aceito no run do Metis na conversa pessoal cujo dono é o dono do item e quem pediu o run.
- **O que o run recusa, fechado.** `checkRunContext` lança erro, que derruba a montagem e a activity, como já faz:
  - item de memória de outra Room no run de agent;
  - item pessoal em run de agent, em run numa Room, ou em run do Metis de outra pessoa;
  - no Metis, item de Room em que a pessoa não é membro ativo naquele momento (saiu, foi removida ou está suspensa);
  - item retirado, substituído, apagado ou de outro workspace.

  O erro diz só o tipo da origem, nunca o item.
- **Conjunto lido na hora.** O conjunto de Rooms do Metis é lido no mesmo instantâneo em que o run lê o contexto e de novo a cada chamada de `recall_memory`, como as Tools são relidas a cada chamada (ADR-0064). Quem sai de uma Room no meio do run não recebe mais itens dela na chamada seguinte.
- **Citação.** O Metis cita a decisão com uma ref do servidor (Room, data, quem confirmou). O post confere a citação contra o mesmo conjunto (como o G4 faz com os recortes, ADR-0060); o link abre a mensagem de origem só para quem lê a Room, e dá 404 aos outros. Num rascunho para outra Room, a decisão citada conta como origem de fora daquela Room, com a aprovação explícita da pessoa (ADR-0086, DEC-054).
- **O resumo da Room** entra com a origem `room` e o id da Room do run (ADR-0113); não é lido pelo Metis.
- **Sem cópia.** O Metis lê as decisões na hora; nada da Room vai para a memória pessoal (ADR-0111).

## Alternativas rejeitadas

- **Metis lendo toda Room que a pessoa já leu, ou que o Owner pode ler:** quem saiu de uma Room continuaria vendo o que ela decide depois; e o Owner leria pelo Metis o que ADR-0031 só permite com registro de cada abertura.
- **Copiar as decisões das Rooms para a memória pessoal:** a cópia sobreviveria à saída da Room e ao Delete permanently.
- **Conferir só na montagem, sem reler em `recall_memory`:** um run longo continuaria lendo uma Room que a pessoa acabou de deixar.
- **Uma origem `metis_room_memory` separada:** é o mesmo item com o mesmo rótulo; o que muda é o conjunto de Rooms aceito, e isso é regra do G1, não da origem.

## Consequências

- O Metis responde "o que decidimos esta semana?" com as decisões das Rooms da pessoa, citando a origem.
- `checkRunContext` passa a receber, além da Room e da agent version, o conjunto de Rooms do Metis e o dono da conversa.
- O que continua igual no ADR-0059: G2, Collections de origem no run e o rótulo dos trechos.

## Como é conferido

Ainda não está no código. A #990 acrescenta as origens a `run-context.unit.test.ts` (item de outra Room derruba a montagem); a #991, o item pessoal recusado fora da conversa do dono; a #992, o teste de integração com a pessoa removida e suspensa de uma Room (o Metis não recebe nem cita a decisão dela) e com dois workspaces. A eval noturna (#985) tem o canário Room → Metis de quem saiu.

## Quando rever

Se o Metis precisar ler `fact` ou `open_question` das Rooms, se alguém pedir ao Metis a memória de uma Room arquivada que a pessoa já deixou, ou se o canário de quem saiu falhar.

## Em linguagem simples

Antes de o agent responder, o Ágora confere a etiqueta de cada coisa que ele vai ler. Agora a lista de etiquetas aceitas inclui a memória da Room e a memória pessoal. O agent de uma Room só lê a memória daquela Room, e nunca a memória pessoal de ninguém. O Metis, no seu chat pessoal, pode ler as decisões das Rooms em que você está agora; se você sair de uma Room, ele deixa de ver as decisões dela na hora.
