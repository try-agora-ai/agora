# ADR-0063: Uma Tool é um servidor MCP remoto ligado pelo Owner no módulo `library`, por uma Connection `mcp` com o token no cofre, operações classificadas pelo Owner e um cliente MCP atrás da porta `ToolServer`, com defesa contra SSRF

Status: proposta
Data: 2026-10-25
Origem: #382. Aplica o épico #4 ("Decisões já tomadas (2026-10-25)": P5, P6, P7, P13, E1, E2, E3, E12 e E13). Emenda o ADR-0043.

## Contexto

O épico 4 põe agents para agir fora do Ágora, começando pelo Linear. O Linear tem servidor MCP oficial remoto (`https://mcp.linear.app/mcp`), que aceita a API key de uma conta no `Authorization: Bearer` (https://linear.app/docs/mcp, consultado em 2026-10-25). A spec MCP 2026-07-28 diz que as anotações de uma tool (`readOnlyHint` e as outras) não são confiáveis. Até aqui não havia Tool, nem cliente MCP; o cofre (ADR-0043) só guardava credenciais OAuth do Notion e do Drive, e só os Connectors liam um token. O endereço de uma Tool é texto do Owner, que a API chama de dentro da rede do serviço: sem guarda, ele aponta para o Postgres, o Valkey ou o endereço de metadados da nuvem (SSRF).

## Decisão

- **Tools no módulo `library` (E1).** A Library já é dona das Connections, das Collections (o público aponta para uma) e da porta do cofre. A Tool usa uma Connection `kind = 'mcp'`, que já tem quem conectou, quando, a conta e a credencial, sem data source no Core; a conta é o nome que o Owner deu, também como id da conta no cofre. A tabela `tool` guarda a Connection, o nome, o endereço, o público (`audience_collection_id`: nulo para o Workspace, P6, com chave estrangeira composta, então só Collection do mesmo workspace) e o estado; `tool_operation` guarda nome, descrição, schema de entrada, `read` ou `write` e a sugestão do servidor (`read_only_hint`). Retirar é lógico (ADR-0024): a Tool fica `retired` e a Connection `removed`; a operação que o servidor deixou de oferecer fica `removed`. Ids `tool_…` na API (ADR-0013). Migration `0031_tools`.
- **Classificação só pelo Owner (P7).** Toda operação nasce `write`, "Needs approval", inclusive na lista relida; só o Owner marca `read`. O `readOnlyHint` do servidor vai à parte, como sugestão para a tela, e nunca decide. Relida a lista, a operação que continua oferecida guarda a classificação e recebe a descrição, o schema e a sugestão novos.
- **Só o Owner gerencia (P5).** `canManageTools` no `policy`. As rotas (`/library/tools`: criar, listar, ler, mudar o público, classificar, trocar o token e retirar) respondem 404 a quem não é Owner, como a um recurso que não existe.
- **O token vai ao cofre e a API não o lê (E3).** A API lista as operações com o token que o Owner acabou de mandar, antes de guardá-lo; um token recusado, um endereço recusado ou um servidor fora não guardam nada. "Update list" é a troca do token (o mesmo ou outro): relê as operações com ele e só então o substitui no cofre. O cofre ganha o provedor `mcp`, que guarda só o token, sem refresh nem validade, e recusa um `mcp` que traga um deles. A API guarda, troca e retira, pelas rotas de sempre (`/v1/credentials`, `/replace`, `/retire`).
- **Emenda do ADR-0043: o Run Worker chama o cofre, e a leitura do token é por provedor.** `CREDENTIALS_CALLER_TOKENS` aceita `run-worker`. O Run Worker só lê o access token; a política nova `may_read_token_of(serviço, provedor)` diz de quem: os Connectors só de `notion` e `google_drive`, o Run Worker só de `mcp`, a API de nenhum. A leitura negada responde 403 `forbidden` sem o token. O uso pelo Run Worker chega com a #384.
- **Cliente MCP atrás da porta `ToolServer` (E2).** `@modelcontextprotocol/client` 2.4 (spec 2026-07-28), importado só em `adapters/mcp/` (o Biome barra no resto), por Streamable HTTP, com o token como bearer. A porta tem `listOperations` e `callOperation`; 30 s por padrão, e quem chama dá outro prazo (a escrita, 60 s, #386). 401 ou 403 viram `token_refused`; prazo vencido ou resposta que não é MCP, `server_unavailable`. Um erro do SDK nunca é registrado: pode citar o endereço.
- **Defesa contra SSRF.** Antes de abrir qualquer conexão: só `https`, sem usuário nem senha no endereço, sem `localhost` (RFC 6761), e o endereço, literal ou resolvido, tem de ser público (fora de loopback, redes privadas, link-local com o de metadados, CGNAT, multicast, reservados, NAT64 e IPv4 mapeado em IPv6). Todos os endereços do nome têm de ser públicos, e a conexão vai só a eles: o `fetch` do adaptador fixa o `lookup` nos endereços conferidos e não segue redirecionamento, então um nome que muda de endereço depois da conferência (DNS rebinding) não leva a outro lugar. `TOOL_SERVER_ALLOWED_HOSTS` (`host:port`) libera HTTP simples num endereço desta máquina para desenvolvimento e testes; a API recusa subir com ele em produção.
- **Servidor MCP falso do Linear.** Em `@agora/domain/testing`, com `@modelcontextprotocol/server` só em `devDependencies`: `list_issues`, `get_issue` e `create_issue`, anotados como o Linear, conta cada requisição HTTP e cada chamada, quer o token dado e simula 401 e demora. Serve à integração do adaptador e das rotas e, adiante, ao workflow, ao fim a fim e à demonstração automatizada. O `FakeToolServer` em memória serve aos testes de caso de uso.
- **Auditoria (E12).** `tool.created`, `tool.token_replaced` e `tool.retired` no `audit_entry`, com a coluna nova `tool_id` (sem chave estrangeira, como `collection_id`), na transação da mudança. Só ids: nunca o endereço, a conta nem o token.
- **Observabilidade (E13, ADR-0014).** Span `tool_server.list` com `agora.tool_server.outcome` e `agora.tool_server.operation_count`; contador `agora.tool_server.call.count` por pedido (`list`) e desfecho. Uma linha de log por Tool criada, trocada e retirada, com ids e a contagem de operações. O endereço, a conta e o token não vão a log, span nem métrica; um teste com palavra-canário confere os três no processo da API.

## Alternativas rejeitadas

- **Um módulo `tools` novo:** repetiria a Connection e a credencial que a Library já tem.
- **Confiar no `readOnlyHint`:** um servidor que mente faria uma escrita passar sem aprovação.
- **A API lendo o token do cofre para atualizar a lista:** abriria a regra do ADR-0043 para a API, que hoje não lê token nenhum.
- **O `@modelcontextprotocol/sdk` 1.x, ou a API GraphQL do Linear direto:** a linha antiga segue a spec de antes; o GraphQL serviria só ao Linear, contra "Tools externas via MCP".
- **Só conferir o endereço resolvido antes de conectar, com o `fetch` global:** o `fetch` resolve de novo ao conectar, e um nome com TTL curto passaria pela conferência e conectaria num endereço privado.
- **OAuth com registro dinâmico de cliente no servidor MCP:** o fluxo, a renovação e a reconexão no cofre para um ganho que a conta dedicada já dá (P5); fica para depois.

## Consequências

- Mais fácil: a #384 monta as operações da Room a partir de `tool` e `tool_operation`, filtra pelo público e lê o token pelo Run Worker; a #386 chama a escrita pela mesma porta, com 60 s.
- Mais difícil: a lista de operações só se atualiza quando o Owner manda um token, porque a API não lê o do cofre; uma operação nova do servidor não aparece ao agent até lá (P7, de propósito).
- Uma Collection removida que é o público de uma Tool não é recusada nem limpa: a Tool continua com ela e, pela regra da #384, não vale em Room nenhuma até o Owner mudar o público.
- Proibido: importar o SDK MCP fora de `adapters/mcp/`; abrir conexão a um servidor de Tool sem passar pela guarda; devolver o token em resposta; gravar o token, o endereço ou argumentos de operação em log, span, métrica ou auditoria.
