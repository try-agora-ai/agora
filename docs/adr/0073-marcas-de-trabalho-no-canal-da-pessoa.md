# ADR-0073: A lista lê runs trabalhando no Postgres e usa o aviso de atenção para atualizar a marca

Status: proposta
Data: 2026-10-27
Origem: #417

## Contexto

A barra precisa indicar trabalho numa Room diferente da aberta, sem revelar atividade a não membros ou suspensos. A lista já compõe participação e aprovações numa transação somente de leitura, e `room.attention` já avisa cada membro ativo para reler a lista (ADR-0070).

## Decisão

- `GET /rooms` acrescenta `agentWorking` somente ao item de membro ativo. O contrato assume `false` para respostas de APIs anteriores. O item suspenso continua limitado a id, nome e acesso.
- `listRoomsWithApprovals`, no módulo `runs`, consulta em lote as Rooms com algum run `working`. A consulta recebe só as Rooms ativas da pessoa e filtra workspace. Participação, aprovações e trabalho usam o mesmo snapshot `REPEATABLE READ`.
- O canal da pessoa aceita atenção de tipo `working`. Os caminhos que iniciam, retomam ou terminam um run anunciam depois do commit, uma vez por mudança nova. A aprovação já anuncia a passagem para espera. O SSE leva somente `{ roomId, kind: "working" }`, com id público e sem `id:` de sequência.
- `followAttention` revalida workspace e participação ativa com `requireRoomAccess` e `canPostMessage` antes de entregar cada aviso. Serializa as entregas e aguarda as leituras em andamento ao encerrar. O Owner que apenas lê não recebe atividade na barra.
- O aviso invalida a leitura; não representa um contador local. Reconexão e releitura recuperam avisos perdidos. Nenhuma migration, cache de permissão ou assinatura adicional por Room.

## Alternativas rejeitadas

- **Seguir o log de todas as Rooms no navegador:** envia conteúdo desnecessário, multiplica leituras e confunde presença com observação da barra.
- **Derivar a marca da digitação efêmera:** uma expiração no Valkey apagaria a marca de um run ainda trabalhando.
- **Contar inícios e fins no cliente:** um aviso perdido ou dois runs simultâneos deixariam a marca incorreta.

## Consequências

A lista faz uma consulta adicional em lote. Cada mudança anuncia aos membros ativos e cada destinatário revalida o acesso antes da entrega. A tela inicial, que ainda não abre um stream sem Room, conserva a releitura periódica existente; com outra Room aberta a atualização chega por SSE.

## Como é conferido

- `room-working.int.test.ts`: dois runs, último término, fila, estados finais, reenvio, suspensão, não membro e dois workspaces.
- `approval-notices.int.test.ts`: retomada depois da decisão e cancelamento de run parado.
- `room-working.routes.int.test.ts`: contrato HTTP, aviso SSE de outra Room e ausência de conteúdo ou sequência.
- `Work.working.test.tsx`: início, término e recuperação na reconexão; `room-marks.test.tsx`: prioridade única.
- `qa-agents.spec.ts`: jornada original do QA, trabalho iniciado com a outra pessoa já fora da Room, tamanho, cor, tooltip e movimento reduzido no Chromium.

## Quando rever

Quando a releitura da lista por mudança tiver custo observável, ou quando a tela inicial precisar receber atenção por um stream sem Room.

## Em linguagem simples

A marca verde consulta se ainda existe algum agent trabalhando. Um aviso pequeno manda atualizar a lista, sem trazer a conversa. Quem perdeu acesso não recebe esse aviso. Se a conexão cair, a lista confere de novo quando voltar.
