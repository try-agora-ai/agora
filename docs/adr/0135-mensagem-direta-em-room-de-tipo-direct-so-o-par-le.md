# ADR-0135: A mensagem direta é uma Room de tipo `direct`, de um par fixo de pessoas, única por par no workspace, que só as duas leem; nem o Owner nem o Manager a veem

Status: proposta
Data: 2026-11-19
Origem: #1160, a primeira fatia do épico "Direct messages". Ela parte do estudo `brain/20-agora/agora/raw/2026-11-19-mensagem-direta.md`, a opção A. As decisões estão na seção "Decisões" da issue: o fundador pediu a feature em 2026-11-19 e delegou ao orquestrador as regras pendentes, que pode rever no staging. Este ADR segue o desenho do ADR-0086 (a conversa pessoal como Room de tipo `personal`) e restringe o ADR-0031 (a leitura do Owner) a `kind = 'room'`.

## Contexto

Hoje, para falar em particular com outra pessoa, só há um caminho: criar uma Room de dois. Esse caminho tem quatro problemas:

- o Owner lê essa Room (ADR-0031);
- ela aparece em "All rooms";
- qualquer admin dela adiciona gente;
- nada impede duas Rooms para o mesmo par.

A conversa pessoal (ADR-0086) mostrou que um `room.kind` diferente de `room` herda da Room o log, o SSE, os anexos, as reações e a leitura. Ela também mostrou que `canSeeRoom` devolve 404 até ao Owner e que as listas de Rooms já filtram `kind = 'room'`. O ADR-0086, porém, não admite uma segunda pessoa na conversa pessoal.

## Decisão

- **Guardar.** A mensagem direta é uma linha de `room` com `kind = 'direct'`. Ela usa o mesmo log de eventos, o mesmo `appendEvent` e as mesmas rotas de mensagem, leitura, tempo real, anexos e reações da Room, pelo id da Room (`room_…`). A coluna `direct_key` guarda o par: os dois ids em ordem fixa, única por `(workspace_id, direct_key)`. Vale `check ((kind = 'direct') = (direct_key is not null))`.
- **Achar ou criar.** `POST /direct-messages` com `userId` faz o seguinte:
  - trava o workspace (`FOR SHARE`, ADR-0026);
  - lê os dois como pessoas ativas dele;
  - grava com `insert … on conflict do nothing` na chave do par e lê a linha.

  Duas aberturas ao mesmo tempo, dos dois lados, dão uma só mensagem direta. Quem decide é a chave única no banco, e não uma checagem em código. Os dois entram como `member`, por `canJoin`, sem admin. A criação não grava evento no log.
- **Só o par.** `canSeeRoom` decide pelo tipo: `room` está ali para quem cada `can` deixar; `personal` e `direct` só para os membros ativos. Qualquer outra pessoa recebe 404 em todas as rotas da Room, como numa Room que não existe, inclusive o Owner, o Manager e quem é de outro workspace. A leitura auditada do Owner (ADR-0031) vale só para `kind = 'room'`.
- **Par fixo.** A mensagem direta não aceita mudança:
  - `canChangeRoomMembers` (que cobre membros, agents e papéis) e `canChangeRoom` (nome e arquivamento) recusam `direct`, e a resposta é 404 também para as duas pessoas dela;
  - uma trigger recusa uma terceira pessoa viva (`active` ou `suspended`) numa mensagem direta, e os `check` recusam mensagem direta padrão ou arquivada.

  Para três pessoas ou para ter um agent junto, abre-se uma Room.
- **Quem abre com quem.** `canStartDirectMessage` decide:
  - qualquer pessoa ativa do workspace abre com outra pessoa ativa do mesmo workspace;
  - consigo mesma, recusa com `cannot_message_yourself` (400), porque o chat pessoal é esse lugar;
  - pessoa de outro workspace, removida ou inexistente: 404, sem dizer qual dos casos.

  `GET /direct-messages/people` lista com quem dá para abrir, só com id e nome.
- **A lista.** `GET /direct-messages` traz as mensagens diretas da pessoa, a mais recente primeiro (última mensagem, ou a criação). Cada uma vem com:
  - a outra pessoa;
  - as não lidas, que são as mensagens da outra pessoa depois do `last_read_seq` (ADR-0126).

  A mensagem direta vazia aberta pelo outro só aparece com a primeira mensagem.
- **Fora de toda superfície de Room.** As leituras de Rooms já filtram `kind = 'room'`: listas, "All rooms", Access log, Runs do workspace, busca de Rooms e de mensagens. Cada leitura que decidia por um booleano `personal` passa a decidir por `RoomKind`. Para `direct`, nesta fatia, a decisão é a mais fechada:
  - sem memória da Room nem checkpoint;
  - sem Routine;
  - sem steer;
  - nenhum agent responde, nem o Metis;
  - no Waiting on you, só o aviso próprio de mensagem direta (#1161, abaixo): nada de aprovação, falha ou menção à parte.
- **O aviso (#1161).** Toda mensagem de pessoa numa mensagem direta é para a outra pessoa, com menção ou sem:
  - em Updates do Waiting on you, uma linha por mensagem direta com o nome da outra pessoa, enquanto houver mensagem dela depois do `last_read_seq`; ler até o fim tira a linha (sem "Earlier");
  - no canal da outra pessoa, `room.attention` com `kind: "direct_message"`, que relê a lista de mensagens diretas e o Waiting on you; a entrega reconfere o acesso;
  - o push genérico do ADR-0124, "Ana sent you a direct message", só para quem está fora do app;
  - o selo da seção "Direct messages" soma as não lidas da lista.

  Uma menção dentro da mensagem direta não gera um segundo aviso. Só os membros ativos dela recebem algo: nem o Owner, nem o Manager, nem um terceiro.
- **Privacidade (ADR-0014).** O conteúdo não vai a log, span nem métrica. O contador `agora.direct_message.opened` leva só o resultado (`created` ou `found`). O log leva só ids.

## Alternativas rejeitadas

- **Entidade à parte (`direct_conversation`, mensagens próprias).** Teria risco zero de aparecer como Room, mas refaz o log, o tempo real, os anexos e as reações. O ADR-0086 já recusou esse caminho pelo mesmo motivo.
- **Estender a conversa pessoal com uma segunda pessoa.** Derruba o "só o dono" do ADR-0086 e mistura o lugar do Metis com a conversa entre pessoas.
- **Room de dois com o Owner lendo, auditado (postura de conformidade).** Quebra a confiança na conversa entre pessoas e diverge do chat pessoal. Fica como alternativa para o fundador pesar na revisão.
- **Achar o par por consulta antes de inserir.** Duplica sob concorrência; a unicidade é do banco.

## Consequências

- **Mais fácil:**
  - a mensagem direta herda da Room tempo real, anexos, reações, ditado e não lido;
  - a mensagem direta com agent (próxima fatia) reaproveita Knowledge, Tools e aprovação da Room.
- **Mais difícil:**
  - toda leitura nova de `room` precisa decidir os três tipos; o tipo `RoomKind` obriga essa decisão nos fatos da policy;
  - a lista é lida de novo a cada 30 s na web e no aviso do canal da pessoa (#1161), que só existe enquanto ela segue alguma Room.
- **Proibido:**
  - ler uma mensagem direta alheia, também como Owner ou Manager;
  - pôr terceiro ou agent nela;
  - renomeá-la ou arquivá-la;
  - abrir uma consigo mesmo.
