# ADR-0080: A Skill é entidade do módulo `library`, com versões imutáveis; a agent version liga a Skill, e o run lê a versão atual dela e soma os recursos dela aos do agent, filtrados pela Room

Status: proposta; emendada (ADR-0082: a Skill deixa de ter Collections)
Data: 2026-10-31
Origem: #644. Aplica o épico #643 ("Decisões já tomadas (2026-10-31)": D1, com o ajuste do orquestrador na mesma data, D2 e D3). Emenda o ADR-0064.

## Contexto

O épico #643 traz as Skills: pacotes de instruções e recursos (nome, descrição, "quando usar", instruções e, opcionalmente, Collections e Tools) que o Owner escreve uma vez em Library → Skills e liga a vários agents. A D1 pedia a Skill no módulo `library` com versão imutável a cada Save, e o agent apontando para versões de Skill. O protótipo aprovado (`skills-library.tsx`, D3) diz, na revisão de uma edição, "New requests from dependent agents will use these changes": editar a Skill muda os agents que a usam, sem salvar cada um. E a demonstração do épico diz que, arquivada, a Skill sai dos agents novos e os que a usam continuam funcionando.

## Decisão

- **A Skill mora na Library (D1).** Tabelas `skill` e `skill_version` (migration `0039`), como `agent` e `agent_version`: a `skill` guarda o nome atual, o estado (`active` ou `archived`) e aponta para a versão atual; a `skill_version` guarda nome, descrição, "quando usar" e instruções, e as tabelas `skill_version_collection` e `skill_version_tool` guardam os recursos de cada versão, só com ids e chave estrangeira composta com o workspace. As três só recebem inserção (um trigger recusa update e delete). Editar com mudança grava a versão n + 1; salvar igual não grava nada. O nome é único entre as Skills ativas do workspace, sem distinguir maiúsculas, garantido por índice.
- **Quem gerencia (`canManageSkills`).** Só o Owner cria, edita, arquiva, restaura, lista e lê uma Skill, como as Tools e a Library. Qualquer outro recebe 404, igual a uma Skill que não existe. Escolher Skills para um agent é de quem edita o agent (`canManageAgents`), que lista as ativas em `GET /agents/skills` (nome e descrição, sem as instruções).
- **A agent version liga a Skill, não uma versão dela (ajuste da D1).** A tabela `agent_version_skill`, só de inserção, liga a agent version às Skills, como a `agent_version_tool` (ADR-0064), e mora na Library pelo mesmo motivo: o módulo `agents` declara a interface `AgentSkills` e a Library a implementa (`agentSkills`). O run lê a versão atual de cada Skill, como o protótipo promete. `skillIds` no corpo do agent segue a regra de `toolIds`: ausente, mantém; vazio, tira todas; uma Skill de outro workspace, ou arquivada que a versão anterior não tinha, recusa o pedido inteiro com 422 `validation_failed`.
- **Arquivar não tira a Skill de quem a tem.** Arquivada, ela sai das escolhas do editor de agent e não pode ser editada até ser restaurada, mas os agents cujas versões a ligam continuam a recebê-la no run, com a última versão salva. Restaurar com o nome tomado por outra Skill ativa recusa com 409 `skill_name_taken`.
- **No run, depois das instruções do agent (D2).** `buildRunContext` acrescenta, depois das instruções da agent version, a seção "Skills you have. Follow a Skill's instructions when its "When to use" applies:" com um bloco `<skill name="…">` por Skill, com "When to use", as instruções e, quando houver, a frase das Collections dela que a Room usa. O item tem a origem da agent version, que escolheu as Skills, e passa pela conferência do G1 (#307).
- **Recursos somados e filtrados pela Room (D2, emenda do ADR-0064).** As Tools de um run passam a ser as da agent version mais as das versões atuais das suas Skills (`runToolIds`), no Tool Gateway e na execução da escrita aprovada; a Room decide quais valem, pela mesma `readRoomSearchScope` e pela mesma `canUseToolInRoom`. Uma Collection da Skill não concede nada: a busca continua alcançando só as Collections da Room (ADR-0059), e o run só nomeia ao modelo as Collections da Skill que a Room usa.
- **Observabilidade (ADR-0014).** A linha "run skills used" leva o id do run, o do agent e quantas Skills o run recebeu, quando recebeu alguma. As linhas "skill created", "skill edited", "skill archived" e "skill restored" levam ids e o número da versão. Nunca o nome nem as instruções, que são texto do Owner.

## Alternativas rejeitadas

- **A agent version apontar para uma versão de Skill (D1 literal):** editar a Skill não chegaria a nenhum agent até alguém salvar cada um, o contrário do que o protótipo aprovado diz e do motivo de existir a Skill. O ajuste foi aceito pelo orquestrador em 2026-10-31.
- **Copiar as instruções da Skill para a agent version ao salvar:** o mesmo problema, e o texto repetido em cada agent.
- **Somar as Collections da Skill ao escopo da busca:** uma Skill passaria a conceder acesso, o que a Room e as Collections decidem (ADR-0059, ADR-0064).
- **As tabelas no módulo `agents`:** o mesmo ciclo de import que o ADR-0064 evitou para as Tools.

## Consequências

- Mais fácil: a #645 (telas de Library → Skills e o seletor no editor de agent) parte de contratos prontos (`SkillResponse`, `AgentSkillChoiceListResponse`, `skills` e `skillIds` no agent).
- Mais difícil: um run não diz sozinho com que versão de Skill respondeu; a versão vigente no início dele se descobre pela data das versões. Cada geração lê as Skills da versão e as Collections da Room.
- Proibido: dar a uma Skill um recurso de outro workspace; uma Collection da Skill ampliar a busca de uma Room; gravar o nome ou as instruções de uma Skill em log, span ou métrica.

## Como é conferido

- `packages/domain/src/modules/library/skills.int.test.ts`: criar, editar (versão 2, e salvar igual não grava), nome repetido, arquivar e restaurar, membro e outro workspace recebendo "não encontrada", Collection de outro workspace recusada, "Used by".
- `packages/domain/src/modules/agents/agent-skills.int.test.ts`: ligar, manter, desligar, Skill arquivada e de outro workspace.
- `packages/domain/src/modules/runs/run-skills.int.test.ts`: as instruções depois das do agent, com nome e "quando usar", a linha de log só com a contagem, a edição e o arquivamento da Skill, as Collections só as da Room, e as Tools só onde a Room permite, com o modelo falso.
- `apps/api/src/routes/skills.routes.int.test.ts` e `packages/domain/src/modules/policy/can-manage-skills.unit.test.ts`: as rotas, os 404 e a regra em tabela.

## Quando rever

Se for preciso reproduzir exatamente a resposta de um run antigo, ou se o fundador quiser que um agent fique preso a uma versão de Skill (por exemplo, para Skills de origem Ágora, com versão publicada).

## Em linguagem simples

O Owner escreve uma Skill uma vez e a liga a quantos agents quiser. Quando ele muda a Skill, as próximas respostas de todos esses agents já seguem a mudança; as versões antigas ficam guardadas. Se ele arquivar a Skill, ninguém mais pode escolhê-la, mas os agents que já a tinham continuam usando. A Skill não dá acesso a nada: as Collections e as Tools dela só valem numa Room que já permite essas Collections e Tools.
