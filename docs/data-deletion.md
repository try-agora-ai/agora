# Exclusão de dados de uma conta

## A regra

Decisão do fundador em 2026-11-07 (issue #998): **os dados são apagados só quando a conta é excluída e o cliente pede, por email ao suporte, e então em até 30 dias.** Tudo o mais fica, para que as funções do produto continuem funcionando: as mensagens das Rooms ([ADR-0010](adr/0010-seq-da-room-por-trava-e-contador.md)) e a linha do usuário, anonimizada, entre elas.

Sair de um workspace, ser removido dele ou encerrar um workspace não apaga nada por si. O pedido é tratado à mão pela equipe; o produto não apaga nada sozinho.

Este documento não promete mais que isso. Qualquer promessa além (base legal, certificado de exclusão, prazo menor, apagar mensagens) é decisão do fundador e entra aqui antes de entrar na interface.

## Onde a regra aparece

- Em Manage, no fim de **People**, para Owner e Manager: o texto em inglês e o link para o email de suporte, `support@tryagora.ai`, confirmado pelo fundador em 2026-11-07 (`apps/web/src/components/agora/data-deletion-rule.tsx`). O endereço vem de `SUPPORT_EMAIL`, dado ao build da web ([DEVELOPMENT](DEVELOPMENT.md#configuração)).
- Na ajuda do produto, que o Metis lê (ADR-0083): a página Manage, em [`apps/run-worker/help/manage.md`](../apps/run-worker/help/manage.md).

## O que é apagado

Só o que é da conta e que nenhuma função de outra pessoa usa:

- o login: as linhas de `session` e `account` (tabelas do Better Auth, fora do [ADR-0024](adr/0024-exclusao-logica-em-todo-dado-de-produto.md));
- o nome e o email, trocados em `user` por valores sem dado pessoal;
- as conversas pessoais com o Metis, que saem de todas as listas pela marca `deleted_at`.

## O que fica

- **O log da Room.** `room_event` só recebe inserções: um trigger recusa `UPDATE` e `DELETE`, por qualquer caminho, inclusive o manual (ADR-0010). As mensagens que a pessoa escreveu, os anexos delas, as entradas e saídas e os runs que ela pediu continuam no histórico de cada Room. A conversa pessoal também é uma Room (`room.kind = 'personal'`): os eventos dela ficam, mesmo marcada como apagada.
- **A linha de `user`, anonimizada.** `room.created_by` e o registro de acesso apontam para ela.
- **O registro de acesso** (`audit_entry`) e as linhas marcadas pelo ADR-0024, como a de `workspace_member` com `status = 'removed'`.
- **A memória das Rooms** (`memory_item`, ADR-0110): cada item é uma cópia curta de mensagens da Room e fica como elas. `confirmed_by`, `assignee_user_id` e `retracted_by` apontam para a linha de `user` anonimizada. Quem confirmou o item, ou um admin da Room, pode esvaziar o texto dele no app com Delete permanently; isso fica bloqueado enquanto a memória da Room estiver desligada ou a Room arquivada (só de leitura, ADR-0110), e o admin religa a memória ou restaura a Room para apagar. A exclusão da conta não esvazia esses textos.
- **O conteúdo do workspace**: arquivos de Files, Connections, Collections, agents e Skills, que outras pessoas usam. Um Owner pode removê-los no app, como sempre; isso não faz parte da regra.

A interface diz isso em duas frases: apagamos os dados da conta excluída em até 30 dias, a pedido; as mensagens já postadas ficam no histórico da Room.

## Passo a passo manual

Quem executa: alguém da equipe com acesso ao Postgres do produto. Nenhum comando vai para log com nome, email ou conteúdo de mensagem.

1. **Receber o pedido.** Confirme que quem pede é o titular, pelo email da conta, e que ele pede a exclusão da conta. Responda pelo mesmo endereço. Anote a data: o prazo é de 30 dias a partir dela.
2. **Achar a conta.** O `user_id`, na tabela `user`, pelo email.
3. **Conversas pessoais.** Em todos os workspaces, `room` com `kind = 'personal'`, `created_by = <user_id>` e `deleted_at` nulo recebe `deleted_at = now()`. É a mesma marca de quando a pessoa apaga a conversa no app. Os eventos ficam (ADR-0010).
4. **Login.** Apague as linhas de `session` e `account` com `user_id = <user_id>`. A pessoa deixa de conseguir entrar.
5. **Anonimizar.** Em `user`, troque o nome por `Removed person` e o email por `removed+<user_id>@invalid`. A linha fica.
6. **Fechar o pedido.** Responda, dentro dos 30 dias, com o que foi apagado e o que fica, nas palavras desta página. Registre a data de conclusão no mesmo fio de email.

## Quando rever

Quando um serviço, uma tabela ou um storage novo passar a guardar dado da conta, ou quando a exclusão deixar de ser manual. A exclusão automática, ou o apagamento do conteúdo do log da Room, pede ADR próprio, como o ADR-0024 deixa pendente.
