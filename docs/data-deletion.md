# Exclusão de dados de quem sai e de workspace encerrado

A regra é do fundador (2026-11-07, issue #998): **apagamos tudo em até 30 dias, a pedido por email ao suporte.** Vale para os dados de quem saiu de um workspace e para os de um workspace encerrado. O pedido é tratado à mão pela equipe; o produto não apaga nada sozinho.

Este documento não promete mais que isso. Prazo, canal e o que fica estão aqui; qualquer promessa além (base legal, certificado de exclusão, prazo menor) é decisão do fundador e entra aqui antes de entrar na interface.

## Onde a regra aparece

- Em Manage, no fim de **People**, para Owner e Manager: o texto em inglês e o link para o email de suporte (`apps/web/src/components/agora/data-deletion-rule.tsx`). O endereço vem de `SUPPORT_EMAIL`, dado ao build da web ([DEVELOPMENT](DEVELOPMENT.md#configuração)).
- Na ajuda do produto, que o Metis lê (ADR-0083): a página Manage, em [`apps/run-worker/help/manage.md`](../apps/run-worker/help/manage.md).

## O que fica, de propósito

- **O log da Room.** `room_event` só recebe inserções: um trigger recusa `UPDATE` e `DELETE`, por qualquer caminho, inclusive o manual ([ADR-0010](adr/0010-seq-da-room-por-trava-e-contador.md)). As mensagens que a pessoa escreveu nas Rooms, as entradas e saídas (`member.added`, `member.removed`) e os runs que ela pediu continuam no histórico de cada Room. A conversa pessoal com o Metis também é uma Room (`room.kind = 'personal'`): os eventos dela ficam, e a conversa sai de todas as listas pela marca `deleted_at`.
- **O registro de acesso.** `audit_entry` também só recebe inserções; quem abriu que Room e quando fica.
- **As marcas de remoção.** Pelo [ADR-0024](adr/0024-exclusao-logica-em-todo-dado-de-produto.md), remover no produto marca a linha (`removed`, `removed_at`) e não a apaga. A linha de `workspace_member` com `status = 'removed'` fica.

A interface diz isso em uma frase: as mensagens já postadas nas Rooms ficam no histórico da Room.

## Passo a passo manual

Quem executa: alguém da equipe com acesso ao Postgres do produto, ao banco e ao storage dos Connectors e ao app como Owner do workspace. Nenhum comando abaixo vai para log com nome, email ou conteúdo de mensagem.

### 1. Receber o pedido

1. Confirme quem pede: o próprio titular, pelo email da conta, ou um Owner do workspace, pelo email de Owner. Responda pelo mesmo endereço.
2. Anote a data do pedido. O prazo é de 30 dias a partir dela.
3. Ache os ids: o `user_id` da pessoa (tabela `user`, pelo email) e o `workspace_id` (tabela `workspace`).

### 2. Pessoa que saiu do workspace

1. **Conversas pessoais.** Marque como apagadas as conversas pessoais dela naquele workspace que ainda não estão: `room` com `kind = 'personal'`, `created_by = <user_id>`, `workspace_id = <workspace_id>` e `deleted_at` nulo recebem `deleted_at = now()`. É a mesma marca de quando a pessoa apaga a conversa no app, e impede que a conversa volte se ela entrar de novo no workspace. Os eventos ficam (ADR-0010).
2. **Arquivos que ela enviou à Library (Files).** Só Owners enviam arquivos. No app, como Owner, remova cada arquivo dela na Connection Files da Library; ache-os por `uploaded_file.uploaded_by = <user_id>` (nulo nos arquivos enviados antes da migration `0014_connection_details.sql` dos Connectors: na dúvida, pergunte ao Owner que pediu). A remoção tira o arquivo do Core: documento, índice e trechos no Qdrant (#316, #324). Depois apague do storage o objeto original de cada um: a remoção pelo app só marca a linha em `uploaded_file` e deixa o objeto (ADR-0024). As chaves estão em `uploaded_file.blob_key`.
3. **Anexos de mensagem.** Os objetos de `message_attachment` com `uploaded_by = <user_id>` no workspace: apague-os do storage pelo `blob_key`.
4. **Connections dela.** Se ela conectou Notion ou Drive em nome do workspace, remova a Connection no app; o Core apaga o data source inteiro, com índice e trechos (#316).
5. **Conta.** Se a pessoa não está ativa em nenhum outro workspace, apague as linhas de `session` e `account` dela (login e senha, tabelas do Better Auth, fora do ADR-0024) e troque nome e email em `user` por um valor sem dado pessoal (`Removed person`, `removed+<user_id>@invalid`). A linha de `user` fica, porque `room.created_by` e o registro de acesso apontam para ela. Se ela segue ativa em outro workspace, a conta fica.

### 3. Workspace encerrado

1. Faça os passos 2.1, 2.3 e 2.5 para cada pessoa do workspace.
2. Remova no app todas as Connections, inclusive Files, e cada arquivo de Files. O Core apaga os data sources do workspace, com índice e trechos.
3. Apague do storage todos os objetos do workspace: os `blob_key` de `uploaded_file` e de `message_attachment` com aquele `workspace_id`.
4. O que fica: o log das Rooms (ADR-0010), o registro de acesso e as linhas marcadas do workspace.

### 4. Fechar o pedido

Responda a quem pediu, dentro dos 30 dias, com o que foi apagado e o que fica, nas palavras desta página. Registre a data de conclusão no mesmo fio de email.

## Quando rever

Quando um serviço, uma tabela ou um storage novo passar a guardar dado de pessoas, ou quando a exclusão deixar de ser manual. A exclusão automática, ou o apagamento do conteúdo do log da Room, pede ADR próprio, como o ADR-0024 deixa pendente.
