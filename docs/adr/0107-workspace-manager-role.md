# ADR-0107: O workspace tem três papéis, e o Manager cuida das pessoas sem ler Rooms

Status: proposta (#952), sobre a regra do fundador de 2026-11-07 no épico #947; emendada pelo [ADR-0153](0153-billing-e-usage-em-creditos-lidos-do-razao-e-dos-eventos-de-uso.md) (o Manager vê Usage em créditos, nunca em dólar)
Data: 2026-11-07
Origem: #952 (fatia 6 do épico #947).
Emenda: ADR-0026 (papéis escritos pelo domínio) e ADR-0045 (o Owner lê toda Collection pelo papel) no que segue; as demais garantias permanecem.

## Contexto

Até aqui o workspace tinha dois papéis: Owner e member. Toda tarefa de administração, de convidar uma pessoa a ver todas as Rooms, ficava com o Owner. Empresas querem delegar a gestão de pessoas, grupos e consumo a alguém de RH ou de operações sem dar a essa pessoa a leitura de todas as conversas. O fundador decidiu em 2026-11-07: o Manager convida e remove pessoas, gerencia grupos e vê o Usage; não lê todas as Rooms (só o Owner, com registro), não mexe em Security nem promove ou rebaixa Owners.

## Decisão

- `workspace_member.role` aceita `owner`, `manager` e `member` (constraint no banco, `WorkspaceRole` no domínio e nos contratos). O convite continua criando só `member`; o Owner atribui Manager e Owner depois, por `PUT /members/:userId/role`.
- As decisões ficam no módulo `policy`:
  - `canManagePeople` (Owner ou Manager): ver People, convidar, reenviar e revogar convite.
  - `canRemoveFromWorkspace(ator, alvo)`: o Owner remove qualquer pessoa; o Manager remove só quem é `member`, nunca um Owner nem outro Manager, nem a si mesmo: para sair do workspace, o Manager pede a um Owner, que o remove ou o rebaixa a member antes. A remoção lê o papel de quem age e o do alvo depois do lock do workspace (#153); quem não gerencia pessoas recebe `forbidden` antes de saber se o alvo existe.
  - `canManageWorkspace` continua só do Owner e passa a significar atribuir papéis e "Allow creating agents".
  - `canSeeUsage` (Owner ou Manager) decide o Usage (#949), que mostra somas e nomes, nunca conteúdo de run; o "See every run" dele só aparece para o Owner. O Usage lista os agents que mais gastaram: para o Manager, um agent que ele não veria fora das Rooms pela regra do ADR-0106 aparece como "Hidden agent", com o custo e o número de runs, mas sem o nome. O Owner vê todos os nomes. `canManageGroups` (Owner ou Manager) é o ponto de decisão de grupos (#951), que chega nessa issue.
  - Governance (#948) continua só do Owner, por `canManageWorkspace`.
  - `canSeeAllRooms` (All rooms e Access log), `canSeeRuns`, `canReadRoom` e o resto de Library continuam só do Owner. Security segue a mesma regra quando existir.
- A Room que fica sem ninguém quando o Manager remove a última pessoa dela vai para o Owner mais antigo, nunca para o Manager: herdar a Room seria lê-la. O papel de quem remove é lido sob o lock do workspace.
- O Manager não lê Collections pelo papel: como o member, lê as abertas e as que tem por grant. Mudar um Owner para Manager suspende a pessoa nas Rooms cujo requisito de entrada os grants não cobrem, como já acontece de Owner para member (ADR-0054); de Manager para Owner, ela volta.
- Na web, Manage aparece para Owner e Manager. O Manager vê só People e Usage (All Rooms, Governance e Runs somem, e o endereço deles leva a People); em People, só "Remove from workspace" nos members e as ações dos convites. O Owner ganha "Make manager" e "Change to manager".
- People continua respondendo 403 a quem é do workspace e não pode agir, inclusive ao Manager que tenta mudar papéis; quem é de outro workspace recebe 404, como antes.

## Alternativas rejeitadas

- **Permissões soltas por pessoa (RBAC configurável):** mais flexível, mas multiplica combinações sem pedido do produto e espalha a regra fora do `policy`.
- **Manager como Owner sem All rooms:** deixaria o Manager ler toda Collection pelo papel e mudar papéis, o oposto da regra do fundador.
- **Usar o papel `admin` do plugin de login:** o nome colide com o admin da Room do glossário, e as regras do plugin não são as nossas (ADR-0026).

## Consequências

Uma pessoa de RH pode convidar e remover sem ver conversas. O workspace continua com ao menos um Owner (o trigger do último Owner já cobre Owner → Manager). O cadastro direto de pessoas de desenvolvimento (`addToWorkspace`) não cria Managers, porque o plugin só conhece os próprios papéis; o Owner nomeia depois. Uma migration troca a constraint de papel, sem mudar dado existente.

## Como é conferido

`can-manage-people.unit.test.ts`, `can-manage-workspace.unit.test.ts` e `can-see-all-rooms.unit.test.ts` (tabela dos três papéis); `identity/manager.int.test.ts` (convite, remoção, recusas, rebaixamento e dois workspaces); `library/demoted-owner.int.test.ts` (Owner → Manager com e sem grant); `api/routes/manager.routes.int.test.ts` (403 em All rooms, Access log, Runs e papéis; 404 entre workspaces; Manager rebaixado perde People na requisição seguinte); `schema-migrations.unit.test.ts` (constraint); `Members.manager.test.tsx` (Manage e menus).

## Quando rever

Quando grupos (#951) chegarem, para ligar `canManageGroups`; ao criar Security; ou se o produto pedir permissões configuráveis por pessoa.

## Em linguagem simples

Agora há três papéis. O Owner manda em tudo. O Manager cuida das pessoas: convida, tira quem é member, vai cuidar dos grupos e ver o consumo, mas não lê as conversas nem muda o papel de ninguém. O member usa o produto.
