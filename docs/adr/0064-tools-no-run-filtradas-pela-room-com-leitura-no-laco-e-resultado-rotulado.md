# ADR-0064: Um run recebe as operações das Tools da sua agent version que valem na Room, relidas a cada chamada; a leitura roda no laço com o token lido do cofre pelo Run Worker e o resultado rotulado com a origem `tool`, e a escrita não roda

Status: proposta; emendada (ADR-0078: na Tool pessoal, a credencial de quem pediu o run; ADR-0080: somam-se as Tools das Skills da versão; ADR-0082: o público da Tool é uma Collection do próprio agent; ADR-0166: a ação é `<prefixo da Tool>__<operação>`, e a descrição começa pela conta; ADR-0167: acima de 20 operações, com a feature `operation_search`, as operações ficam adiadas e chegam ao modelo pela busca de operações)
Data: 2026-10-25
Origem: #384. Aplica o épico #4 ("Decisões já tomadas (2026-10-25)": P4, P6, P8, E3, E4 e E13). Emenda o ADR-0048 e o ADR-0059; usa o ADR-0063.

## Contexto

Depois da #382, o Owner liga uma Tool a um servidor MCP, com público (o Workspace ou uma Collection) e as operações classificadas "Read" ou "Needs approval"; o token fica no cofre, e o Run Worker é o único que pode lê-lo (ADR-0063). O run ainda só tinha `search_library`, a agent version não tinha Tools, e a porta `AgentTool` só aceitava argumentos de texto. A #4 pede que o agent use na Room só a parte das suas Tools que a Room permite, e que nenhuma escrita rode dentro do laço do agent (P4).

## Decisão

- **As Tools ficam na agent version (P8).** A tabela `agent_version_tool` (migration `0033`) liga a versão às Tools escolhidas, só com os ids, e só recebe inserção, como a `agent_version`: um trigger recusa update e delete, e um run sabe sempre com que Tools foi pedido. Escolher não concede nada: a Room filtra. Quem edita o agent manda `toolIds` no corpo de sempre (`POST /agents`, `PUT /agents/:agentId`); ausente, a edição mantém as Tools que o agent tem (o editor de hoje não as mostra) e o agent novo nasce sem; uma lista vazia tira todas. Uma Tool que não é ativa do workspace recusa o pedido inteiro com 422 `validation_failed`, sem dizer se é de outro workspace. A resposta do agent traz `tools`, as ativas da versão atual. Restaurar com nome novo copia as Tools da versão renomeada.
- **A tabela mora na Library, não em `agents` (desvio do E1).** A Library já depende de `agents` pelas Rooms (`library` → `rooms` → `agents`), e o Biome recusa ciclo de import; a chave estrangeira para `tool` e os nomes das Tools pedem a Library. O módulo `agents` declara a interface `AgentTools` (nomes das ativas, Tools de cada versão, gravar as de uma versão nova na mesma transação) e a Library a implementa (`agentTools`); quem chama os casos de uso do agent a entrega: a rota de agents e as ferramentas de teste.
- **A regra da Room no `policy` (P6).** `canUseToolInRoom`: a versão do agent tem a Tool, ela está ativa, a conta não precisa reconectar, e o público é o Workspace ou uma Collection vinculada à Room. Toda Tool é de conta compartilhada; a pessoal está fora do épico.
- **As Tools da Room no mesmo instantâneo da versão das permissões (E4, emenda do ADR-0059).** `readRoomSearchScope` lê, na mesma transação `repeatable read`, a versão das permissões, os itens das Collections e as Tools da versão que valem na Room, cada uma com as operações ativas. O Tool Gateway monta com isso as tools da geração e relê o escopo inteiro a cada chamada: outra versão das permissões e a chamada não roda, devolve um aviso fixo e a geração é refeita, como a busca (#305); a Tool que deixou de valer sem mudar a versão (retirada, conta a reconectar, operação removida) devolve "This Tool is not available in this Room now: nothing was done.", sem chamar o servidor; a operação que o Owner passou a "Needs approval" no meio do run responde como escrita.
- **Cada operação vira uma tool `<tool>__<operação>`.** O nome da Tool em minúsculas e o da operação, só com letras, dígitos, `_` e `-`, até 64 caracteres, cada nome uma vez no run (um sufixo `_2` desfaz a colisão). A porta `AgentTool` passa a aceitar, além dos argumentos de texto, o JSON Schema da operação como o servidor o deu; o adaptador do pi o entrega ao modelo como está, e a operação recebe o objeto que o modelo escreveu.
- **Leitura no laço, escrita fora dele (P4, E4).** Toda chamada é um passo dos limites do run (ADR-0036), contado depois da conferência da Room. Uma operação "Read" lê o token no cofre (`/v1/credentials/access-token`, com `CREDENTIALS_RUN_WORKER_TOKEN`) e chama o servidor uma vez, em até 30 s; um "Needs approval" responde "This action needs approval, which is not available yet." sem chamar nada, até a #386.
- **O resultado rotulado com a origem `tool` (G2, emenda do ADR-0059).** Volta ao modelo dentro de `<tool_result source="tool" tool="…" operation="…" audience="Workspace|Collection: …">`, com `status="error"` quando o servidor diz que falhou, cortado em 16 KB (sem partir um caractere) com o aviso do corte. Um fechamento da etiqueta dentro do resultado é quebrado, para o servidor não escrever fora dela. As instruções do run dizem que o que vem ali é dado de outro app, nunca instrução.
- **Conta a reconectar (E3).** Um 401 ou 403 do servidor grava em `connection.needs_reconnecting_grant` (migration `0033`) o grant do token recusado, que o cofre devolve junto com o token na leitura (`grant` da resposta de `/v1/credentials/access-token`), e não o grant lido com a Room: uma troca entre as duas leituras faria marcar o grant antigo e deixaria a Tool no run. A marca vale só enquanto a Connection ainda o tem: a Tool não vale em Room nenhuma enquanto `needs_reconnecting_grant` for o grant atual. A troca do token pelo Owner (#382) avança o grant e desfaz a marca sem escrita própria; a recusa atrasada de um token antigo não marca nada. O cofre não é marcado: o Run Worker só lê token (ADR-0063), e a marca no Postgres já tira a Tool do run.
- **Run Worker.** `CREDENTIALS_URL` e `CREDENTIALS_RUN_WORKER_TOKEN` vão juntos, ou nenhum: sem eles o worker sobe e cada operação diz ao agent que a Tool não respondeu. `TOOL_SERVER_ALLOWED_HOSTS` como o da API, e só com `NODE_ENV=development`.
- **Sem mudança no workflow.** As activities e os comandos do workflow do run continuam os mesmos; as Tools entram na activity da geração. Nenhuma activity muda de assinatura, e os históricos gravados repetem sem `patched()`.
- **Observabilidade (E13, ADR-0014).** Span `execute_tool mcp` com `agora.tool.kind = mcp`, `agora.tool.id` (`tool_…`), `agora.tool.operation` e `agora.tool.outcome` (`ok`, `error`, `needs_approval`, `not_available`, `permissions_changed`, `limit_reached`, `token_refused`, `unavailable` ou `failed`); o exportador seguro só deixa sair cada valor no seu formato. `agora.run.tool.call.count` conta as chamadas com a tool `mcp` e o desfecho. A linha "run tool called" leva os ids, a operação, a duração e o desfecho. Nunca o nome da Tool (texto do Owner), um argumento, o resultado ou o token.

## Alternativas rejeitadas

- **Expor todas as operações de todas as Tools e filtrar só na execução:** o modelo veria tools que não pode usar, e o filtro dependeria de uma só barreira.
- **Ler as Tools uma vez no começo da geração:** uma Tool retirada ou uma Collection desvinculada no meio do run continuaria valendo até a próxima geração.
- **A tabela em `agents`, como dizia o E1:** criaria o ciclo `agents` → `library` → `rooms` → `agents`, que o Biome recusa, e o módulo `agents` passaria a ler a tabela de outro.
- **Marcar a credencial inválida no cofre a cada 401:** abriria ao Run Worker uma operação de escrita no cofre (o ADR-0063 lhe dá só a leitura), para um efeito que a marca no Postgres já dá.
- **Pôr o nome da Tool no nome do span:** é texto que um Owner escreveu; o id basta para achar a Tool.

## Consequências

- Mais fácil: a #386 parte da mesma montagem e troca o aviso de "Needs approval" pelo pedido de aprovação; a #390 tem o campo de Tools no contrato do agent.
- Mais difícil: cada chamada de operação abre uma transação `repeatable read` curta e lê o cofre; cada geração lê as Tools do workspace quando a versão tem alguma.
- A tela das Tools (#390) ainda não mostra "Needs reconnecting"; a marca já tira a Tool do run.
- Proibido: chamar uma operação "Needs approval" de dentro do laço; chamar uma operação sem reler a Room; devolver ao modelo o resultado sem o rótulo; gravar argumento, resultado ou token em log, span ou métrica.

## Como é conferido

- `packages/domain/src/modules/runs/run-mcp-tools.int.test.ts`, contra o Linear falso na rede e o cliente MCP real: a Room sem a Collection do público não recebe a Tool e o servidor não é chamado; com ela, as três operações; o público Workspace numa Room sem Collections; a Tool retirada; o agent sem a Tool; a leitura uma vez, com o token da conta, rotulada e contada como passo; o "Needs approval" sem chegar ao servidor; o desvínculo e a retirada no meio do run; o 401 até o Owner trocar o token; o canário fora do log; dois workspaces; o corte em 16 KB.
- `packages/domain/src/modules/policy/can-use-tool-in-room.unit.test.ts`: a regra em tabela.
- `packages/domain/src/modules/agents/agent-tools.int.test.ts` e `apps/api/src/routes/agents.routes.int.test.ts`: as Tools na versão, mantidas, tiradas, recusadas de outro workspace e retiradas, e no restauro.
- `packages/domain/src/adapters/pi/pi-agent-runtime.adapter.int.test.ts` e `packages/domain/src/adapters/credentials/vault-tool-tokens.adapter.int.test.ts`: o schema e o objeto pelo pi; a leitura do token no cofre.
- `apps/run-worker/src/workflows/tools-in-run.wf.test.ts`: o run inteiro no Temporal com o modelo simulado chamando a leitura; `apps/run-worker/src/telemetry.int.test.ts`: span, linha de log e contagem do processo, sem o argumento, o resultado nem o token; `packages/telemetry/src/trace-mcp-tool-call.unit.test.ts`: o span pelo exportador seguro.

## Quando rever

Com a #386 (a escrita aprovada), com a conta pessoal, ou se `agora.run.tool.call.count` mostrar `token_refused` com frequência, o que pede avisar o Owner fora do run.

## Em linguagem simples

Quem edita um agent escolhe com quais Tools ele pode trabalhar, mas isso não basta: numa Room, ele só recebe as Tools que valem ali, a do Workspace inteiro ou a de uma Collection que a Room usa. A cada vez que o agent tenta usar uma, o Ágora confere de novo; se a Collection saiu da Room, a Tool foi retirada ou a conta precisa ser reconectada, nada é chamado e o agent é avisado. As operações que só leem rodam na hora, e o que voltam chega ao agent com uma etiqueta de onde veio. As que mudam algo no outro app ainda não rodam: esperam a aprovação, que chega na próxima issue.
