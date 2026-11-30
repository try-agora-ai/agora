# ADR-0171: A entrada numa Room de time inicia um Run de boas-vindas do agent principal, uma vez por Room e pessoa

Status: proposta
Data: 2026-11-30
Origem: #1411, fatia do discovery `~/brain/20-agora/agora/raw/2026-11-28-onboarding.md` (decisão do fundador de 2026-11-28: "o agent do time dá oi e boas-vindas a quem entra") e os critérios da revisão Codex de 2026-11-28 (`~/brain/20-agora/agora/raw/2026-11-28-revisao-codex-discoveries.md`). Usa a Room do time e o agent principal do [ADR-0175](0175-time-e-uma-room-marcada-pelo-modelo-com-agent-principal.md), a reserva de créditos do ADR-0151 e a regra de ativação do [ADR-0174](0174-emails-do-ciclo-de-vida-e-sinais-de-ativacao.md).

## Contexto

Até aqui todo Run nascia de um pedido: a menção de uma pessoa (#18), o turno da conversa sobre a mensagem dela (ADR-0117), a mensagem de uma Routine (ADR-0123) ou o fim de uma call (#1265). O fundador quer que o agent do time cumprimente a Room quando ela nasce e cada pessoa que entra nela, por um Run de verdade, que conta créditos e escreve na Room só por `appendEvent`. A revisão Codex pediu: revalidar o principal, o destinatário, a membership e a chave antes de saudar; deduplicar criação e entrada; reservar créditos; contexto mínimo; nenhuma ação externa disparada por uma entrada; e que esse Run fique fora da ativação humana da #1414.

## Decisão

- **Gatilho.** O Run de boas-vindas é um Run comum do agent principal (`room.lead_agent_id`), cujo `trigger_seq` é o evento de entrada: o `member.added` de quem entra (um admin o adiciona, ou um Owner entra por "Join Room") e, para quem criou a Room do time, o último `agent.added` do principal. Quem o "pede" (`requested_by`) é a pessoa saudada, então as checagens de todo Run valem.
- **Revalidado até o fim.** Antes do modelo e no post (`runMayAnswer`), um oi confere de novo o que o admitiu: a Room ainda saúda, o agent ainda é o principal e não está arquivado, e a pessoa saudada (que num "Try again" pode não ser quem clicou) ainda é ativa no workspace e na Room. Senão, termina sem postar.
- **Quando, e recuperável.** Depois do commit da entrada, `welcomeToTeamRoom` (módulo `onboarding`) lê a Room: de time, não arquivada, com "Welcome new members" ligado e com um principal ativo, não arquivado. Escolhe a primeira tarefa do modelo para o principal pela identidade do modelo (`agent.template_agent`), ou a primeira do modelo. A entrada vale mesmo quando ninguém é saudado. Um oi perdido depois do commit da entrada (processo interrompido) é recuperado: o reenvio da mesma entrada tenta de novo, saudando quem o evento gravado nomeia (nunca o corpo reenviado), e aplicar o modelo de novo tenta de novo o oi de quem criou a Room (só dele); a marca garante um só.
- **Sob o lock da Room.** `queueWelcomeRun` (módulo `runs`) segura a membership da pessoa no workspace antes do lock da Room (ADR-0026) e decide de novo, na transação que grava o Run e sob o lock: a pessoa é membro ativo do workspace e da Room (`canPostMessage`), a Room não está arquivada, é de time, está ligada, o agent ainda é o principal, está nela e está ativo (a linha dele é segurada antes da da Room, então um arquivamento termina antes ou depois), a pessoa ainda não foi saudada e a entrada ainda não tem Run; e faz ali mesmo a admissão do Run (ADR-0151), reservando os créditos sob o id dele. Só depois grava a marca, o Run e o `run.state_changed`.
- **Uma vez por Room e pessoa.** A tabela `run_welcome` (`workspace_id`, `room_id`, `user_id`, `run_id`, `first_task`) tem índice único em `(workspace_id, room_id, user_id)` e é gravada na transação do Run. A saudação da criação e a da entrada usam a mesma marca; o mesmo evento processado duas vezes acha a marca, e o índice de `run` por gatilho e agent impede um segundo Run. Uma saudação recusada (desligada, sem créditos) não grava marca: uma entrada futura pode saudar.
- **Créditos sem linha na Room.** A admissão de um oi é a de todo Run (`admitRunIn`: plano retido, teto `hard` do agent, saldo), mas feita antes de qualquer escrita, e não depois do evento: recusada, inclusive por uma mudança de plano concorrente, nada é gravado (nem Run, nem marca, nem a linha "sem créditos" que um pedido de pessoa mostraria).
- **Contexto mínimo.** O Run lê o tom, as instruções da versão do agent (o que o time faz), uma seção com a data, o nome do agent e o da Room, e o pedido de saudar a pessoa pelo nome de exibição, sugerindo a primeira tarefa. Nada de mensagens, memória, Skills nem quadro de atividade da Room: quem entra não lê o histórico pelo oi.
- **Nenhuma ação.** O Run de boas-vindas não recebe Tools (nem busca, nem histórico, nem operações), não reage com emoji e não recebe direcionamento (ADR-0122): uma menção ao principal enquanto ele saúda ganha um Run próprio. Um "Try again" (e um "Try again" dele) responde à mesma entrada com o mesmo agent, então continua oi: a marca é achada pela Room, pelo gatilho e pelo agent do Run com que foi gravada.
- **Fora da ativação.** A #1414 conta só Runs cujo gatilho é uma `message.posted` de pessoa; o gatilho do oi é um evento de entrada, então ele não é o primeiro valor nem conta para "ativado". Um teste prova.
- **Desligar.** `room.welcome_new_members` (padrão ligado); o admin ativo de uma Room de time ativa troca em Configurações ("Welcome new members"), por `canChangeRoomWelcome` e `PUT /rooms/:roomId/welcome`. Uma Room que não é de time responde 404 a essa rota.
- **Observabilidade.** A linha `room welcome` com `roomId`, `userId` e `outcome` (`queued`, `not_a_team_room`, `room_archived`, `switched_off`, `no_lead`, `not_a_member`, `already_welcomed`, `no_credits`) é a fonte do contador por desfecho, como `routine fired`. Nunca o nome nem o texto (ADR-0014).

## Alternativas rejeitadas

- **Mensagem do sistema, sem modelo:** o fundador pediu o agent do time, e um texto fixo não diz o que aquele time faz.
- **Mensagem de pessoa disparando a menção, como a Routine:** escreveria na Room uma fala que ninguém disse e entraria na ativação da #1414 como pedido humano.
- **Workflow próprio no Temporal disparado pela entrada:** mais uma peça para um Run que o caminho de sempre já lança e cuja varredura já relança.
- **Run com o contexto normal da Room:** quem entra receberia, pelo oi, o resumo do que se falou antes; e o oi leria Tools que agiriam por uma entrada.
- **Gravar a marca mesmo quando recusado:** um workspace sem créditos no dia da entrada nunca mais saudaria aquela pessoa.

## Consequências

- Migration aditiva (0126): coluna `room.welcome_new_members` e tabela `run_welcome`.
- `run.requested_by` de um oi é a pessoa saudada, que não o pediu: a lista de Runs do Owner mostra o oi como dela.
- A rota de membros e "Join Room" passam a chamar `addRoomMemberAndWelcome` e `joinRoomAndWelcome`; outras entradas (convite para a General, calls externas) não saúdam, porque não são Rooms de time.

## O que reabre

O fundador pedir oi fora das Rooms de time; medida de que o oi custa mais do que traz; a tela de troca do principal; ou a necessidade de saudar de novo quem volta à Room.
