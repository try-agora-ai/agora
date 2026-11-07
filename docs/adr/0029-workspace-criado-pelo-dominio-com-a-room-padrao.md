# ADR-0029: O workspace é criado por um caso de uso nosso, junto com a Room padrão, e o aceite do convite põe a pessoa nela na mesma transação

Status: aceita; substituição parcial proposta no ADR-0103 (composição do cadastro)
Data: 2026-10-16
Origem: #115
Substitui: em parte o ADR-0026 (o item de Consequências "o plugin continua cuidando [...] da criação do workspace")

## Contexto

O fundador decidiu (2026-10-15) que todo workspace nasce com uma Room padrão, com o Owner como admin, e que toda pessoa que entra no workspace entra nela. A #115 exige que, se a Room não puder ser gravada, o workspace não seja criado. O workspace era criado pela rota `createOrganization` do plugin `organization` do Better Auth (ADR-0020), que grava o workspace e o Owner em escritas separadas, sem transação, e não aceita gravar mais nada junto. A tabela `room` é do módulo `rooms`, que depende de `identity`; `identity` não pode importar `rooms`.

## Decisão

- Criar o workspace é um caso de uso nosso (`createWorkspace`, em `identity`), sobre as tabelas do plugin: numa transação, grava o workspace, o Owner em `workspace_member` e o que o chamador passa em `startRooms`. A porta `IdentityProvider` perde `createWorkspace`, e o adaptador do Better Auth deixa de chamar `createOrganization`.
- O módulo `rooms` expõe a operação completa (`createWorkspaceWithDefaultRoom`), que passa a criação da Room padrão a `createWorkspace`, como `removeFromWorkspace` passa a saída das Rooms a `removeMember` (ADR-0026). A rota `POST /workspaces` chama essa operação.
- A Room padrão é uma Room com `room.is_default = true`. Um índice único parcial (`room_workspace_id_default_key`) garante no máximo uma por workspace; a criação na mesma transação garante que existe. O nome inicial é "General", e o admin a renomeia como qualquer outra.
- Uma trigger (`room_keep_default`) recusa apagar a Room padrão e tirar a marca dela, com a constraint `room_default_kept`, para qualquer caminho, inclusive SQL à mão. A exceção é apagar o próprio workspace. Nenhum código do produto apaga Room (ADR-0024); a trigger existe para que um fluxo futuro de arquivar ou apagar Rooms não a alcance sem decisão.
- A sessão não muda ao criar o workspace: `resolveViewer` já faz a sessão sem workspace agir no workspace da pessoa, e o login seguinte cai nele (hook de sessão do adaptador).
- Aceitar um convite põe a pessoa na Room padrão como membro, com `member.added` de autoria dela, na mesma transação. O módulo `rooms` expõe `acceptInviteIntoDefaultRoom`, que passa a entrada a `acceptInvite`. A ordem de travas do ADR-0026 fica, para o aceite: o convite; a linha do workspace em `FOR SHARE` (`holdWorkspace`), como quem põe uma pessoa numa Room a partir do vínculo de workspace; a linha da Room padrão (`FOR UPDATE`); a linha da pessoa em `workspace_member` (inserida, ou reativada se ela tinha sido removida); por fim `room_member`. A linha de `workspace_member` vem antes de `room_member` porque a chave estrangeira de `room_member` aponta para ela; é uma linha nova, ou uma marcada `removed` que nenhuma outra operação toca, e toda operação que muda vínculo de workspace trava antes o workspace, que o aceite já segura: não há ciclo.
- Sair do workspace já tirava a pessoa de todas as Rooms na mesma transação (ADR-0026); a Room padrão é uma delas, sem regra especial. Sair só da Room padrão continua permitido, e ela continua para os demais.
- Um workspace criado antes desta decisão não tem Room padrão: o aceite do convite continua funcionando e só não põe a pessoa em Room nenhuma.

## Alternativas rejeitadas

- **Continuar com `createOrganization` e criar a Room depois, numa segunda transação:** um erro entre as duas deixa um workspace sem Room padrão, o que a #115 proíbe; desfazer apagando o workspace contraria o ADR-0024.
- **Criar a Room no hook `afterCreateOrganization` do plugin:** roda depois de o workspace e o Owner já estarem gravados, fora de transação, e o hook não recebe a nossa transação.
- **Marcar a Room padrão no workspace (`workspace.default_room_id`):** a tabela é do modelo do plugin, e a coluna nova teria de ser declarada a ele; a referência circular entre `workspace` e `room` exigiria inserir e depois atualizar. A marca na própria Room dá a unicidade com um índice parcial.
- **Recusar apagar a Room padrão só num caso de uso:** não há caso de uso de apagar Room; a regra só existiria no papel. A trigger vale para qualquer caminho.
- **Travar a Room padrão antes do workspace no aceite:** fecha um ciclo com a remoção, que trava o workspace e depois as Rooms; `default-room-races.int.test.ts` reproduz o `40P01`.
- **Criar a Room padrão dos workspaces antigos numa migration:** exige escolher criador, nome e membros para dados que já existem; fica para o fundador decidir (está no pull request da #115).

## Consequências

- O plugin `organization` continua cuidando só da sessão e do workspace ativo; toda escrita em workspace, membros e convites é nossa.
- Um workspace e sua Room padrão nascem e somem juntos; a Room padrão não pode ser apagada nem perder a marca.
- Toda entrada no workspace por convite também entra na Room padrão; quem entrar por outro caminho no futuro (por exemplo, SSO com provisionamento) precisa passar pelo mesmo caso de uso ou repetir a entrada.
- Uma remoção espera um aceite em andamento no mesmo workspace, e o aceite espera a remoção; os dois são curtos.

## Como é conferido

- `default-room.int.test.ts`: criar o workspace cria a General com o Owner como admin e registra `default room created` com os ids; uma segunda Room padrão na mesma transação é recusada pelo índice e o workspace não é criado; apagar a Room padrão ou tirar a marca é recusado (`room_default_kept`); quem aceita o convite entra como membro, com `member.added`; sair da Room padrão funciona e ela continua para os demais; a remoção do workspace tira a pessoa dela; dois workspaces têm Rooms padrão diferentes e um não vê a do outro; um workspace sem Room padrão continua aceitando convites.
- `default-room-races.int.test.ts`, com barreira real no Postgres: o aceite que chega com a remoção parada na Room padrão espera e entra depois dela; a remoção que chega com o aceite parado na Room padrão espera e tira a pessoa depois dele; o aceite com o workspace travado por uma remoção espera sem travar a Room padrão antes (com a ordem invertida, o teste falha com `40P01`).
- `default-room.routes.int.test.ts`: o mesmo pela API, com 404 para a Room padrão de outro workspace.

## Quando rever

Quando o produto aceitar uma pessoa em mais de um workspace, quando houver entrada no workspace por outro caminho que não o convite, ou quando houver um fluxo de arquivar ou apagar Rooms.

## Em linguagem simples

Todo workspace novo já vem com uma Room chamada General, e quem cria o workspace é o admin dela. Quem entra no workspace por convite entra automaticamente na General. Para garantir que nunca exista um workspace sem a General, o próprio Ágora passou a criar o workspace, em vez de deixar isso com a biblioteca de login, que não grava as duas coisas juntas. A General não pode ser apagada, mas cada pessoa pode sair dela. Workspaces criados antes desta mudança continuam sem General até o fundador decidir se elas devem ser criadas.
