# ADR-0026: Convites e papéis do workspace são casos de uso nossos sobre as tabelas do plugin, e o banco garante o último Owner

Status: proposta; a criação do workspace passou ao domínio, com a Room padrão (ADR-0029); a mudança de papel suspende e devolve nas Rooms (ADR-0054)
Data: 2026-10-15
Origem: #10, #146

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
- **Ordem única de travas.** Toda operação que mexe no vínculo de uma pessoa com o workspace ou com uma Room trava as linhas nesta ordem, e nunca volta a uma etapa anterior:
  1. A linha do workspace. Quem muda o vínculo de workspace (remover, mudar papel, autorizar a criar agents) a trava em `FOR NO KEY UPDATE` (`lockWorkspaceAndReadCaller`), antes de qualquer outra linha, inclusive no rebaixamento, em que a trigger do último Owner a pediria depois. Logo depois da trava, na mesma transação, relê o papel de quem age, e o módulo `policy` decide a permissão com esse papel, não com o lido no começo da requisição (#153): um Owner rebaixado ou removido enquanto esperava a trava recebe `forbidden`, como quem nunca foi Owner. Quem põe uma pessoa numa Room a partir do vínculo de workspace (adicionar membro, criar Room) a trava em `FOR SHARE` (`holdActiveMembership`) e só então lê, na mesma transação, se a pessoa ainda está ativa no workspace.
  2. As linhas das Rooms (`FOR UPDATE`), em ordem de id quando são várias.
  3. As linhas de vínculo: `room_member` e, por último, `workspace_member`.

  O porquê: dois caminhos que travam as mesmas linhas em ordens diferentes entram em deadlock (`40P01`), que chega a quem chamou como erro interno. Foi o que a revisão reproduziu: a remoção travava workspace → pessoa, e o rebaixamento, pessoa → workspace pela trigger. E uma leitura do vínculo feita antes de esperar uma trava, ou fora da transação, decide sobre um fato que pode mudar durante a espera: a adição lia que a pessoa estava no workspace, esperava a Room e gravava o membro depois de a remoção ter terminado. Com a ordem, a remoção e a entrada numa Room se revezam pela linha do workspace: ou a entrada termina antes e a remoção acha a Room nova na lista, ou a remoção termina antes e a entrada é recusada (`person_not_found` na adição, `not_in_workspace` na criação, que a API responde como sessão encerrada, 401). `FOR SHARE` não conflita com outro `FOR SHARE`, então adições e criações não esperam umas pelas outras; só esperam, e fazem esperar, as mudanças de vínculo de workspace.

  Operações que tocam só uma Room já existente (postar, mudar papel na Room, tirar alguém da Room) travam só a Room: nunca pedem a linha do workspace depois, então não fecham ciclo com a remoção, e a remoção marca a saída da pessoa de cada Room sob a trava dessa Room. Aceitar um convite trava o convite e insere ou reativa a linha da pessoa: a chave estrangeira só toma `FOR KEY SHARE` no workspace, que não conflita com os modos acima, e a linha reativada não é de Owner ativo, então a trigger não roda.
- O link por email é o plugin `magic-link` do Better Auth, com o token guardado como hash, uso único e validade de 10 minutos. A API abre mais duas rotas da biblioteca, `POST /auth/email-link` e `GET /auth/magic-link/verify`, com o mesmo rate limit do login.
- Email sai pela porta `Mailer` (`ports/mailer.ts`). Enquanto o fundador não escolhe o provedor, a única implementação é `createLogMailer`, que registra o tipo do email e não manda nada. Destinatário, texto e token não vão para o log.

## Alternativas rejeitadas

- **Usar as rotas do plugin para convites e membros:** a checagem do último Owner sofre corrida, o token fica em texto puro e o plugin não tem os estados nem o reenvio que a issue pede.
- **Garantir o último Owner só no caso de uso (`SELECT … FOR UPDATE` e contar):** protege só o caminho que lembrar de travar. A trigger vale para todos.
- **Travar a linha da pessoa em `workspace_member`, em vez da do workspace, para pôr alguém numa Room:** a remoção lê a lista de Rooms da pessoa antes de chegar à linha dela, e uma adição que passou por essa linha antes entrega uma Room que a lista não tem.
- **Travar o workspace em `FOR NO KEY UPDATE` também para adicionar e criar Room:** funcionaria, mas faria toda entrada em Room de um workspace esperar pelas outras.
- **Tentar de novo a transação que recebeu `40P01`:** esconde a ordem errada e custa um segundo de espera (`deadlock_timeout`) a cada colisão; a ordem única evita o ciclo.
- **Revezar as remoções só pela trava das Rooms:** a lista das Rooms da pessoa é lida antes dessas travas, e uma Room recebida depois dela escapa. A trava do workspace vem antes da lista; o custo é que duas remoções do mesmo workspace não andam em paralelo, o que é raro e rápido.
- **Guardar `expired` com um job:** é mais uma peça a operar, para um estado que a data já diz.
- **Reenviar o mesmo token:** exigiria guardá-lo em texto puro.
- **Escolher agora um provedor de email:** é decisão de custo e de fornecedor, e fica com o fundador. A porta deixa a troca local.

## Consequências

- Toda escrita em convites e membros passa pelos nossos casos de uso. O plugin continua cuidando da sessão, do workspace ativo e da criação do workspace.
- Uma atualização do Better Auth que mude o modelo de convite aparece no teste de schema do adaptador.
- Apagar uma conta que é o último Owner de um workspace passa a ser recusado pelo banco.
- Uma operação nova que mexa em vínculo segue a ordem de travas acima; um caminho que trave numa ordem diferente é defeito, mesmo que nenhum teste o pegue ainda.
- Uma remoção espera as adições e criações de Room em andamento no workspace, e elas esperam a remoção. As duas são curtas.
- Pessoas que entram com Microsoft sem email confirmado precisam usar o link por email para aceitar um convite.
- Sem provedor configurado, nenhum email chega a ninguém, nem em produção.

## Como é conferido

- `change-workspace-role.int.test.ts`: o único Owner não se rebaixa (`last_owner`, da trigger); em 20 workspaces, os dois Owners rebaixando um ao outro ao mesmo tempo terminam com exatamente um Owner, e o segundo a pegar a trava, já rebaixado pelo primeiro, recebe `forbidden` (#153).
- `remove-member.int.test.ts`, `change-workspace-role.int.test.ts` e `set-agent-permission.int.test.ts`, "an Owner demoted while their … waits for the workspace": com a linha do workspace segurada por uma conexão de teste, o rebaixamento de um Owner entra na fila primeiro e a remoção, a mudança de papel ou a autorização feita por ele entra depois; ela recebe `forbidden` e nada muda. Decidindo com o papel lido antes da trava, os três falham.
- Os mesmos três arquivos, "an Owner removed while their … waits for the workspace": a mesma barreira, com a remoção do Owner (que deixa a linha dele marcada `removed`, ADR-0024) no lugar do rebaixamento. Relendo o papel sem filtrar quem está ativo, os três falham.
- `remove-member.int.test.ts`, "an Owner leaving while another hands them a Room": com a Room do primeiro Owner travada por uma conexão de teste, o segundo sai no meio da remoção do primeiro; a Room dele termina com o Owner que fica. Sem a trava do workspace antes da lista, o teste falha.
- `change-workspace-role.int.test.ts`, "an Owner removed while another demotes them": com a remoção parada numa Room segurando o workspace, o rebaixamento do mesmo Owner começa; as duas respondem pelo domínio (a remoção, sucesso; o rebaixamento, `member_not_found`), nunca `40P01`. Sem a trava do workspace antes no rebaixamento, o teste falha com deadlock.
- `workspace-removal-races.int.test.ts`: a adição esperando a Room enquanto a pessoa é removida termina com a pessoa fora da Room; a remoção segurando o workspace enquanto a pessoa é adicionada a outra Room, ou cria uma, faz a adição responder `person_not_found` e a criação `not_in_workspace`. Sem a leitura do vínculo sob a trava do workspace, os três falham.
- `room-members.int.test.ts`, "a person removed from the workspace is not among the candidates": a lista "Add people" deixa de fora quem foi removido (ADR-0024).
- `remove-member.int.test.ts`, `set-agent-permission.int.test.ts` e `invite.int.test.ts` cobrem a remoção, a autorização e o ciclo do convite; `members.routes.int.test.ts` cobre as rotas, o 403 de quem é member e o isolamento entre workspaces.
- `better-auth-identity.adapter.int.test.ts`: a validação de schema da biblioteca não acusa diferença; o link por email entra uma vez, vence e é guardado como hash.
- `auth.routes.int.test.ts`: as rotas da biblioteca fora das cinco abertas respondem 404, inclusive as de convite do plugin.

## Quando rever

Quando o produto aceitar uma pessoa em mais de um workspace, quando o plugin passar a guardar o token como hash e a travar a contagem de Owners, ou quando o fundador escolher o provedor de email.

## Em linguagem simples

O Owner convida pessoas por email, e as regras ficam no nosso código e no banco, não nas da biblioteca de login: o link do convite é secreto, vale 7 dias e uma vez, e o banco recusa qualquer mudança que deixe o workspace sem Owner, mesmo quando duas pessoas clicam ao mesmo tempo. Quando alguém sai do workspace ao mesmo tempo em que outra pessoa o põe numa Room, as duas coisas acontecem uma depois da outra, sempre na mesma ordem, e a pessoa nunca fica numa Room de um workspace do qual já saiu. Também dá para entrar no Ágora por um link enviado por email. Por enquanto, nenhum email sai de verdade: falta escolher o serviço de envio, e essa escolha, que tem custo, fica com o fundador.
