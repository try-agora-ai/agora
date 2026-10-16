# ADR-0026: Convites e papéis do workspace são casos de uso nossos sobre as tabelas do plugin, e o banco garante o último Owner

Status: proposta
Data: 2026-10-15
Origem: #10

## Contexto

O ADR-0020 pôs o workspace no plugin `organization` do Better Auth e deixou os convites para a #10. O plugin tem rotas de convite e de membros, mas confere o último Owner só no código (conta e depois altera, o que falha com duas requisições ao mesmo tempo), usa o id do convite como token do link, guardado em texto puro, e não tem os estados `revoked` e `expired`. A #10 exige a regra do último Owner no banco, na mesma transação, o token guardado como hash e o reenvio do mesmo convite. Ela pede também um link de entrada por email, e o produto ainda não tem provedor de email.

## Decisão

- O convite é o modelo `invitation` do plugin, renomeado para `invite` (`organizationId` → `workspace_id`), com a coluna nossa `token_hash` declarada ao plugin como campo que nenhuma rota recebe. `workspace` ganha `logo` e `metadata`, que o modelo do plugin pede. Com isso, a validação de schema da biblioteca não acusa diferença (o teste do adaptador confere).
- Convidar, reenviar, revogar, aceitar, mudar papel, autorizar a criar agents e remover pessoas são casos de uso do módulo `identity`, sobre essas tabelas, com `auth` e `inWorkspace`. As rotas do plugin para isso continuam sem montar.
- O token do link são 32 bytes aleatórios nossos; só o SHA-256 fica no banco. O link leva o token no fragmento (`/invite#token=…`), que o navegador não manda a nenhum servidor. Reenviar gera token novo e renova 7 dias, e o link antigo deixa de valer.
- `pending`, `accepted` e `revoked` ficam no banco; `expired` é derivado de `expires_at`. Um índice único parcial deixa um só convite `pending` por email e workspace, e convidar de novo renova esse convite num único `INSERT … ON CONFLICT`.
- Aceitar exige que a sessão tenha o email do convite e que o provedor o tenha confirmado (`emailVerified`).
- O último Owner é garantido por uma trigger em `workspace_member` (`workspace_member_keep_an_owner`). Ao rebaixar um Owner ou marcá-lo `removed`, ela trava a linha do workspace (`FOR NO KEY UPDATE`) e recusa se não sobrar Owner, com a constraint `workspace_member_last_owner`. Vale para qualquer caminho, inclusive SQL à mão. A exceção é apagar o próprio workspace.
- Remover uma pessoa marca a linha dela em `workspace_member` como `removed`, com a data (ADR-0024), e encerra, na mesma transação, as sessões dela naquele workspace, marcando-as vencidas (`expires_at`): o Better Auth recusa a sessão vencida na requisição seguinte e a apaga ele mesmo (ADR-0024). Na mesma transação ela sai de cada Room, com `member.removed`; a Room em que era a única admin passa ao membro mais antigo, e a que fica vazia passa ao Owner que remove ou, quando o Owner remove a si mesmo, ao Owner mais antigo que fica, com `member.added` e `member.promoted`.
- As remoções de um mesmo workspace se revezam: a remoção trava a linha do workspace (`FOR NO KEY UPDATE`, o mesmo modo da trigger) antes de listar as Rooms da pessoa. Sem isso, uma remoção ao lado poderia entregar uma Room a ela depois da lista lida, e a Room ficaria com alguém removido.
- O link por email é o plugin `magic-link` do Better Auth, com o token guardado como hash, uso único e validade de 10 minutos. A API abre mais duas rotas da biblioteca, `POST /auth/email-link` e `GET /auth/magic-link/verify`, com o mesmo rate limit do login.
- Email sai pela porta `Mailer` (`ports/mailer.ts`). Enquanto o fundador não escolhe o provedor, a única implementação é `createLogMailer`, que registra o tipo do email e não manda nada. Destinatário, texto e token não vão para o log.

## Alternativas rejeitadas

- **Usar as rotas do plugin para convites e membros:** a checagem do último Owner sofre corrida, o token fica em texto puro e o plugin não tem os estados nem o reenvio que a issue pede.
- **Garantir o último Owner só no caso de uso (`SELECT … FOR UPDATE` e contar):** protege só o caminho que lembrar de travar. A trigger vale para todos.
- **Revezar as remoções só pela trava das Rooms:** a lista das Rooms da pessoa é lida antes dessas travas, e uma Room recebida depois dela escapa. A trava do workspace vem antes da lista; o custo é que duas remoções do mesmo workspace não andam em paralelo, o que é raro e rápido.
- **Guardar `expired` com um job:** é mais uma peça a operar, para um estado que a data já diz.
- **Reenviar o mesmo token:** exigiria guardá-lo em texto puro.
- **Escolher agora um provedor de email:** é decisão de custo e de fornecedor, e fica com o fundador. A porta deixa a troca local.

## Consequências

- Toda escrita em convites e membros passa pelos nossos casos de uso. O plugin continua cuidando da sessão, do workspace ativo e da criação do workspace.
- Uma atualização do Better Auth que mude o modelo de convite aparece no teste de schema do adaptador.
- Apagar uma conta que é o último Owner de um workspace passa a ser recusado pelo banco.
- Pessoas que entram com Microsoft sem email confirmado precisam usar o link por email para aceitar um convite.
- Sem provedor configurado, nenhum email chega a ninguém, nem em produção.

## Como é conferido

- `change-workspace-role.int.test.ts`: o único Owner não se rebaixa; em 20 workspaces, os dois Owners rebaixando um ao outro ao mesmo tempo terminam com exatamente um Owner. Sem a trava da trigger, o teste falha.
- `remove-member.int.test.ts`, "an Owner leaving while another hands them a Room": com a Room do primeiro Owner travada por uma conexão de teste, o segundo sai no meio da remoção do primeiro; a Room dele termina com o Owner que fica. Sem a trava do workspace antes da lista, o teste falha.
- `remove-member.int.test.ts`, `set-agent-permission.int.test.ts` e `invite.int.test.ts` cobrem a remoção, a autorização e o ciclo do convite; `members.routes.int.test.ts` cobre as rotas, o 403 de quem é member e o isolamento entre workspaces.
- `better-auth-identity.adapter.int.test.ts`: a validação de schema da biblioteca não acusa diferença; o link por email entra uma vez, vence e é guardado como hash.
- `auth.routes.int.test.ts`: as rotas da biblioteca fora das cinco abertas respondem 404, inclusive as de convite do plugin.

## Quando rever

Quando o produto aceitar uma pessoa em mais de um workspace, quando o plugin passar a guardar o token como hash e a travar a contagem de Owners, ou quando o fundador escolher o provedor de email.

## Em linguagem simples

O Owner convida pessoas por email, e as regras ficam no nosso código e no banco, não nas da biblioteca de login: o link do convite é secreto, vale 7 dias e uma vez, e o banco recusa qualquer mudança que deixe o workspace sem Owner, mesmo quando duas pessoas clicam ao mesmo tempo. Também dá para entrar no Ágora por um link enviado por email. Por enquanto, nenhum email sai de verdade: falta escolher o serviço de envio, e essa escolha, que tem custo, fica com o fundador.
