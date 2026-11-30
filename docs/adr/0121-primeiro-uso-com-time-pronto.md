# ADR-0121: O primeiro uso de um workspace novo vem do servidor, e o time pronto é feito pelos casos de uso do catálogo

Status: proposta (launch pack, aprovado pelo fundador em 2026-11-13)
Data: 2026-11-13
Origem: launch pack inspirado no agentes.chat; #647 (estados vazios), #649 ("Try it in a Room"), #116 (agent guia, ainda aberta). Emendado pelo [ADR-0175](0175-time-e-uma-room-marcada-pelo-modelo-com-agent-principal.md) (#1410, 2026-11-30): o time entra numa Room própria, não na General, e o agent do modelo é reencontrado pela identidade do modelo, não pelo nome. Emendado pelo [ADR-0172](0172-primeiro-acesso-em-pagina-inteira-com-plano-e-volta-do-checkout-ligada.md) (#1412, 2026-11-30): o primeiro uso vira página inteira de cinco passos (com conhecimento e plano), sem fechar, e termina na Room do primeiro time.

## Contexto

Um workspace novo nasce com General e a Collection Company, e os estados vazios apontam o próximo passo (#647). Para o lançamento, o fundador pediu um primeiro uso curto (o que a empresa faz, um time de agents pronto, convites) e um checklist persistente com o que falta. Era preciso decidir onde guardar o progresso, como criar os agents sem furar Governance e versões, e com que modelo.

## Decisão

- **Módulo novo `onboarding`**, acima de `agents`, `rooms`, `library`, `identity` e `runs`: importa os `index.ts` deles e ninguém o importa. Dono da tabela `workspace_onboarding` (uma linha por workspace), com a resposta de cada passo e quando o checklist foi dispensado.
- **A linha nasce com o workspace**, na mesma transação, só quando ele é criado pela web (`createWorkspaceWithOnboarding`, que passa um `alsoStart` a `createWorkspaceWithDefaultRoom` da Library, para não criar ciclo). Workspaces anteriores, de exemplo e de demonstração não têm linha e não mostram nada.
- **O passo atual é derivado dos dados**, não do navegador: `company` até haver resposta; `team` até haver um modelo de time escolhido ou um agent ativo; `invite` até a pessoa sair do passo ou haver convite ou segunda pessoa; senão `done`. Fechar o diálogo só o esconde nesta visita.
- **O checklist lê cada linha dos dados**: agent ativo, Tool ativa, Connection de conhecimento ativa (não `mcp`), convite ou segunda pessoa, e um run pedido pela própria pessoa. Cada leitura é uma função do repositório do módulo dono, exportada pelo `index.ts`.
- **Só o Owner vê e muda** o primeiro uso e o checklist (`canSetUpWorkspace`); os demais recebem 404.
- **Modelos de time são dados** (`team-templates.ts`). Aplicar um chama `createAgent` e `addRoomAgent` para cada agent: Governance (`canManageAgents`), modelos permitidos, versão 1 imutável e o evento `agent.added` continuam dos casos de uso donos. Nenhum modelo é chamado.
- **Modelo dos agents criados pelo Ágora:** o modelo padrão que o Owner escolheu (#950); sem escolha, `gpt-6-luna` se o workspace o deixa ligado; senão a recusa `model_not_supported`. Nunca GPT-5 por escolha nossa: o padrão que o workspace ganha sem escolha (#1155), que pode ser o primeiro modelo ligado, não vale aqui.
- **O que a empresa faz** vai para as instruções de cada agent do modelo de time, na versão 1 ("About the company you work for: …"). Não entra no contexto de todo run.
- **Sem transação única para o time.** Cada agent é commitado pelo seu caso de uso; aplicar de novo retoma (o agent ativo com o mesmo nome é reaproveitado, e o que já está na Room fica). O índice único do nome impede duplicata com dois cliques. Pôr na Room padrão é melhor esforço: quem não é admin dela fica com os agents só no catálogo.

## Alternativas rejeitadas

- **Progresso no `localStorage`:** não retoma em outro dispositivo e diverge do que já foi feito por outros caminhos.
- **Colunas novas em `workspace` (identity):** o módulo que decide os passos lê de cinco módulos; guardar ali puxaria essa regra para `identity`.
- **Escrever agents e versões direto numa transação só:** duplicaria regras de `createAgent` (Governance, modelos, Tools, Skills, Collections) fora do módulo dono.
- **Pôr a descrição da empresa no contexto de todo run:** pede uma origem nova no G1 do gate (ADR-0112) e muda a banda fixa do prompt; fica para quando houver lugar de contexto do workspace.

## Consequências

- Agents criados depois, pelo editor, não recebem a descrição da empresa.
- Members, Managers e workspaces antigos não veem checklist.
- A troca do modelo padrão depois não muda os agents já criados (versões imutáveis).
- Novos modelos de time são mudança de código, não de banco.
