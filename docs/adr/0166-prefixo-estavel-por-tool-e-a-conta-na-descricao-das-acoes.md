# ADR-0166: Cada Tool tem um prefixo estável, `<serviço>_<apelido>`, que nomeia as suas ações, e a descrição de cada ação começa pela conta

Status: proposta
Data: 2026-11-28
Origem: #1401 (com os critérios da revisão Codex dos discoveries, 2026-11-28), fatia 1 de `~/brain/20-agora/agora/raw/2026-11-28-tools-sob-demanda.md` (parte 8, opção D1(a)); sondagens P1, P2, P3 e P8 de `~/brain/20-agora/agora/raw/2026-11-24-agents-e-conectores.md`. Emenda o [ADR-0064](0064-tools-no-run-filtradas-pela-room-com-leitura-no-laco-e-resultado-rotulado.md) no nome de cada operação no run.

## Contexto

O ADR-0064 nomeia cada operação no run `<nome da Tool>__<operação>` e desfaz colisão com `_2`, pela ordem de criação. Com duas Tools "Linear", o modelo recebe `linear__list_issues` e `linear__list_issues_2` com a mesma descrição e não sabe qual conta é qual (P1). Quando a primeira sai, o `_2` passa a ser `linear__list_issues` e um transcript, uma memória ou uma retomada apontam para a outra conta (P8). Um nome de Tool longo corta a operação dos 64 caracteres (P3). A Anthropic e a OpenAI recomendam prefixar por serviço, e o que confunde o modelo são nomes quase iguais com a mesma descrição.

## Decisão

- **Prefixo por Tool.** Coluna `tool.prefix`, `<serviço>_<apelido>` em palavras de `[a-z0-9]` unidas por um `_` (nunca `__`), até 24 caracteres. Gravado na criação, pela API key ou pelo OAuth, e nunca muda. Único no workspace, para sempre: o de uma Tool retirada fica reservado (restrição única `(workspace_id, prefix)`), para um nome antigo num transcript, numa memória ou num Run retomado nunca chegar a outra conta. Dois workspaces podem ter o mesmo.
- **Sugestão.** Serviço: o id do catálogo quando o endereço é de um servidor do catálogo, senão o nome da Tool, até 12 caracteres. Apelido: a conta; num email, o primeiro rótulo do domínio (`bot@acme.com` → `acme`), ou a parte local num provedor de email comum. A conta que só repete o serviço ou o nome (a Tool por OAuth, cuja conta é o nome, ADR-0077) não entra. O Owner pode dar outro na criação (`prefix` opcional em `POST /library/tools` e em `POST /library/tools/oauth/start`); um prefixo já usado no workspace ganha `_2`, `_3`, sem erro. A escolha corre na transação que cria a Tool, sob a linha do workspace (ADR-0026).
- **Nome da ação.** `<prefixo>__<apelido da operação>`, até 64. O apelido é a operação como o servidor a dá quando ela é segura, cabe nos 38 que sobram depois do prefixo mais longo e não termina como um apelido de hash (`_` e 12 hex); senão, ela segura, cortada, e terminada por `_` e sempre 12 hex do hash do nome do servidor (o contrato aceita operações de até 128). Assim um apelido gerado nunca é um nome mantido, o apelido depende só da própria operação (duas da mesma Tool coincidem com chance de 2^-48), e o nome não muda com a ordem, com as outras operações nem com as outras Tools: é único por construção, porque o prefixo não tem `__` e é só daquela Tool. O `_2` do ADR-0064 deixa de existir.
- **Descrição e instrução.** A descrição de cada ação começa por `[<Tool> · account <conta> · shared]`, ou `[<Tool> · the account of the person who asked · personal]` na Tool pessoal (ADR-0078). A instrução do run lista cada Tool por prefixo, com a conta e o modo, e diz para perguntar quando o pedido não diz qual conta.
- **Cartão de aprovação.** Mostra a identidade que vai agir: a conta da Tool compartilhada (`toolAccountName`, ADR-0047) ou, na Tool pessoal (`accountOwner`, ADR-0078), "your own account" a quem pediu e "<pessoa>'s own account" aos outros, nunca a conta do Owner que conectou a Tool.
- **Run retomado.** A ação aprovada roda pela Tool da aprovação (`tool_id`), nunca pelo nome, como já fazia; um teste o fixa com outra Tool do mesmo serviço criada e retirada no meio.
- **Migração.** A 0116 acrescenta a coluna e preenche as Tools que existem em duas passadas. Primeiro, os nomes de antes ficam com a sua Tool: o `<nome>__<operação>` sem sufixo do ADR-0064 era da Tool ativa mais antiga com aquele nome, que fica com o nome antigo como prefixo quando ele é válido (`linear`); depois, cada Tool retirada fica com o seu nome antigo quando ele ainda está livre, reservado para sempre. Um `linear__get_issue` guardado num transcript, numa memória ou num reply pausado continua nela; os nomes com `_2` deixam de existir, e quem os chamar recebe que a tool não existe, nunca outra conta. Depois, cada outra Tool, a mais antiga primeiro, recebe a sugestão numerada, retiradas inclusive. Um gatilho `BEFORE INSERT` (`tool_prefix_filled`) dá a sugestão numerada à Tool que uma API anterior crie durante o deploy, e a coluna já sai `NOT NULL`: nenhuma linha fica sem prefixo, e a reserva vale para todas.
- **Contrato aditivo.** `prefix` opcional nos dois corpos de criação, e `prefix` em `ToolResponse`.
- **Observabilidade.** Nenhuma nova: a linha "run tool called" e o span continuam com o `tool_…` e a operação; o prefixo, que pode trazer o nome da conta, não vai para log.

## Alternativas rejeitadas

- **Manter o `_2` e pôr a conta só na descrição (como o agentes.chat):** funciona para a escolha, mas o `_2` não diz nada no nome, que é o que a lista de nomes e uma busca mostram, e continuaria mudando de dono.
- **Uma ação por operação com um parâmetro `account`:** mistura duas Tools num nome, e as regras de aprovação, as contas pessoais e a releitura da Room são por `tool_id` (ADR-0064, ADR-0078).
- **Prefixo editável depois da criação:** renomear muda o nome que um transcript antigo, uma memória ou uma regra lembram; é o defeito P8 de outro jeito.
- **Hash de 6 hex que cresce só quando dois coincidem:** o apelido de uma operação mudaria quando outra entrasse ou saísse da lista; a revisão achou duas operações reais com os mesmos 6 hex.
- **Coluna anulável com a sugestão na leitura:** o prefixo de uma linha sem ele dependeria das Tools lidas junto, e um nome mudaria de dono quando o conjunto mudasse; o gatilho resolve na escrita.
- **Liberar o prefixo de uma Tool retirada:** a Tool nova herdaria os nomes que um transcript ou uma memória guardam da antiga, e o modelo agiria noutra conta; um número a mais custa pouco.
- **Cortar o prefixo quando a operação não cabe:** dois prefixos parecidos ficariam iguais no corte e voltaria o `_2` pela ordem.
- **Recusar um prefixo pedido que já existe:** pediria um código de erro novo e uma volta da tela; o número resolve e a tela mostra o prefixo final.

## Consequências e riscos

- Todo nome de ação muda uma vez no deploy (`linear__create_issue` passa a `linear_acme__create_issue`). Um reply pausado antes do deploy que chame o nome antigo ao retomar recebe que a tool não existe e escolhe de novo.
- Uma Tool que já existia pode ficar com o nome antigo como prefixo (`linear`, não `linear_acme`): é o preço de os nomes guardados não mudarem de conta. Nos Rooms em que a Tool mais antiga não valia, o nome sem sufixo era de outra; esse nome passa a ser da mais antiga, que é a mesma regra da maioria dos Rooms.
- O gatilho fica depois do deploy; uma migration seguinte pode retirá-lo quando nenhuma API anterior estiver no ar.
- O prefixo sugerido de uma Tool por OAuth é só o serviço, porque o servidor MCP não diz a conta; a segunda Tool do mesmo serviço sai `_2`, salvo quando o Owner dá um prefixo na criação.
- Reabre esta decisão: a busca sob demanda (fatia 2) pedir outro formato de nome, ou um provedor que recuse `__`.

## Como é conferido

`packages/domain/src/modules/runs/run-mcp-tools.int.test.ts` (P1: duas Tools "Linear" com nomes e descrições pela conta, e a instrução do run; P8: retirar a primeira não renomeia a segunda, e a Tool criada depois não herda o prefixo; operações de 128 caracteres e com caracteres inseguros com apelidos próprios; P3: nome de 80 caracteres mantém a operação; dois workspaces com o mesmo prefixo), `packages/domain/src/modules/runs/approvals.int.test.ts` (a ação aprovada roda na Tool da aprovação), `apps/web/src/components/agora/room-approvals.test.tsx` (o cartão com a conta pessoal), `apps/api/src/routes/tools.routes.int.test.ts` (o prefixo pedido, numerado e recusado), `packages/domain/src/modules/library/tool-prefix.unit.test.ts` (a sugestão e a numeração) e `packages/domain/src/modules/library/tool-prefix-migration.int.test.ts` (os nomes de antes ficam com a sua Tool, as outras são numeradas por workspace, retiradas inclusive, e o gatilho preenche a Tool criada por uma API anterior).
