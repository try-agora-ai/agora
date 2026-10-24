# ADR-0031: O Owner lê toda Room com o papel lido a cada leitura, e cada abertura vai a um log de auditoria só de inserções, uma por janela

Status: proposta; emendada pelo ADR-0060 (as decisões do gate, `gate.released`, `gate.redone` e `gate.held`, entram no mesmo log, só de inserções)
Data: 2026-10-16
Origem: #21

## Contexto

A #21 dá ao Owner a leitura de toda Room do workspace sem ser membro, com cada abertura gravada (quem, qual Room, quando) e reconexões da mesma leitura sem linhas repetidas. Perder o cargo encerra a leitura na hora, inclusive com o stream aberto. O glossário já tem o log de auditoria, sem nome de tabela, e o produto ainda não tinha nenhuma tabela de auditoria.

## Decisão

- O log de auditoria é a tabela `audit_entry` (`workspace_id`, `type`, `actor_id`, `room_id`, `created_at`), no módulo `rooms` enquanto o único tipo for `owner.room_opened`. Só ids e a hora; nada do conteúdo da Room. Uma trigger (`audit_entry_append_only`) recusa `UPDATE` e `DELETE`, como no log da Room (ADR-0010).
- `canReadRoom` decide pelo papel lido junto com os fatos da Room (`findActiveRole`), nunca pelo da sessão. A leitura do stream confere de novo a cada página e, para quem lê como Owner, a cada checagem periódica do stream (a mudança de papel não avisa no canal da Room).
- Toda leitura de uma Room (abrir, uma página do log, seguir em tempo real) passa por `openRoomForReading`, que grava a abertura quando a pessoa lê sem ser membro, salvo se a última abertura dela nessa Room tem menos de `OWNER_OPENING_WINDOW_MS` (30 minutos por padrão).
- Duas leituras simultâneas gravam uma linha: a gravação toma uma trava consultiva de transação (`pg_advisory_xact_lock`) do par (Owner, Room) antes de ler a última abertura. Ela não trava linha nenhuma, então fica fora da ordem de travas do ADR-0026.
- "Join Room" é `joinRoom`: lê o papel com a linha do workspace em `FOR SHARE` (ordem do ADR-0026), decide por `canJoinThemself` e `canJoin`, e grava `room_member` e `member.added` (autor = o Owner) na transação do `appendEvent`.

## Alternativas rejeitadas

- **Gravar a abertura no log da Room:** todos os membros veriam quem abriu e quando, e a #21 manda o histórico só para Owners; além disso, um evento do log não se apaga e muda o `seq` que todos seguem.
- **Só um log estruturado (`deps.logger`), sem tabela:** a aba "Access log" precisa ler e filtrar as aberturas pela API; o log de linhas não é consultável pelo produto.
- **Janela fixa por balde de tempo com índice único:** garante a unicidade pelo banco, mas uma reconexão que cruza a borda do balde grava outra linha, e a janela deixa de ser "desde a última abertura".
- **Papel tirado da sessão (`auth.role`) na decisão:** um stream aberto antes do rebaixamento continuaria lendo até reconectar.
- **Tabela genérica de auditoria num módulo próprio agora:** sem segundo tipo, seria um módulo sem caso de uso além deste; ela muda de módulo quando o painel geral de auditoria chegar.

## Consequências

- Mais fácil: auditar quem leu o quê, com a mesma regra de só inserções do log da Room.
- Mais difícil: cada leitura de Room faz uma consulta a mais (o papel), e cada leitura de quem é Owner sem ser membro, uma transação a mais.
- A janela é por (Owner, Room), não por sessão do navegador: duas abas dentro da janela contam como uma abertura.
- Proibido: alterar ou apagar uma entrada de `audit_entry`, e decidir leitura de Room pelo papel da sessão.
- Pendente: guardar por 12 meses (glossário) não tem expurgo ainda; vira issue quando o volume pedir, e passa por anonimização ou pelo fluxo próprio da LGPD (ADR-0024).

## Como é conferido

- `owner-reading.int.test.ts`: a abertura grava a entrada; leituras dentro da janela gravam uma; cinco leituras simultâneas, encontradas na trava da tabela, gravam uma (sem a trava consultiva, o teste falha); a trigger recusa `UPDATE` e `DELETE`; o Owner rebaixado deixa de ler com o `auth` de antes; "Join Room" grava `member.added` do próprio Owner e para os registros.
- `owner-follow.int.test.ts`: o stream do Owner rebaixado termina na checagem seguinte, sem nenhuma mensagem nova.
- `owner-opening.unit.test.ts` (janela) e os testes de unidade de `canReadRoom`, `canJoinThemself`, `canAppearInRoom` e `canSeeAllRooms`.

## Quando rever

Quando o log de auditoria ganhar um segundo tipo de entrada, ou quando a consulta do papel aparecer na latência das leituras de Room.

## Em linguagem simples

O Owner pode ler qualquer conversa do workspace, mas cada vez que abre uma conversa da qual não participa fica gravado quem abriu, qual conversa e quando, numa lista que ninguém consegue alterar nem apagar. Reabrir a mesma conversa logo em seguida (recarregar a página, a internet cair e voltar) não gera outra linha por 30 minutos. Se a pessoa deixa de ser Owner, perde a leitura na hora. O custo é uma consulta a mais em cada leitura de conversa.
