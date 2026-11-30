# ADR-0167: Operações de Tool sob demanda

Status: proposta
Data: 2026-11-29
Origem: #1403 (a porta do runtime aceita tools carregadas no meio do Run) e #1404 (a busca de operações), fatias 3, 4 e 5 de `~/brain/20-agora/agora/raw/2026-11-28-tools-sob-demanda.md`, com as decisões D2(a), D3(a), D4(a), D5(b) e D6(a) do fundador (2026-11-28) e os critérios da revisão Codex dos discoveries (2026-11-28). Emenda o [ADR-0064](0064-tools-no-run-filtradas-pela-room-com-leitura-no-laco-e-resultado-rotulado.md) no que o run declara ao modelo.

## Contexto

O ADR-0064 oferece ao modelo toda operação das Tools que valem na Room, sem teto. Com 300 operações são ~158 mil tokens de definições por chamada (P6), e a precisão da escolha cai acima de 30–50 tools. A OpenAI recomenda menos de 20 funções no começo do turno e a Anthropic, menos de ~10 mil tokens de definições. A #1403 já deu à porta `AgentRuntime` a carga no meio do Run: uma tool `deferred` só é declarada depois que um resultado a nomeia em `load`, só por acréscimo, e a retomada depois de aprovação declara de novo o que foi carregado (`transcript.loaded`).

## Decisão

- **Quando adiar (D3, D6).** Só num workspace com a feature `operation_search` (ADR-0132, desligada por padrão) e só quando as operações que valem na Room passam de 20 ou de ~10 mil tokens de definições (texto/4). Abaixo, ou sem a feature, nada muda: toda operação vai declarada, e a busca não aparece.
- **Núcleo fixo.** As tools internas de hoje (memória, histórico, arquivo, `search_library`, `wait_for_run`) e `find_operations`. As operações vão como `deferred`, as mesmas `AgentTool` de antes (`operationTool`), com o mesmo `execute`: releitura da Room com a versão das permissões, passo do limite, conta pessoal, aprovação, cofre e resultado rotulado. A busca só decide quando a definição chega ao modelo.
- **Os nomes ficam visíveis (D4).** A instrução do run lista as operações adiadas por Tool (`- <prefixo>: <operação>, …`, ADR-0166). Acima de 400 nomes, só cada Tool com a contagem.
- **A busca é nossa (D2).** `find_operations(query, limit?)`, no domínio, sem modelo e sem dependência: BM25 em memória sobre o nome da ação (com peso dois), o primeiro 1 KB da descrição e os nomes e descrições dos argumentos (seguindo `$ref` local uma vez cada, até 4 níveis e 200 campos), ou `select:<nome>,<nome>` pelo nome exato. O plural em `s` é a única redução de palavra.
- **Chamada pelo nome exato carrega.** O pi 1.1.0 responde "Tool X not found" a uma tool não declarada antes de qualquer gancho. Cada operação adiada leva `whenUndeclared`, e o adaptador troca aquele resultado, só dela, pela resposta do domínio ("Loaded X: call it again to use it."), que passa pela mesma releitura e pelo mesmo limite do `select:` e a carrega para a chamada seguinte. O resultado é trocado na própria mensagem, que é o transcript que uma pausa guarda.
- **Limites.** 5 resultados por busca por padrão, 10 no máximo; 40 operações carregadas por geração do Run; nunca mais de 128 tools declaradas por requisição (o núcleo mais as carregadas), o menor limite entre os provedores; esses limites valem com a busca ligada, e sem ela o Run fica como antes. O `select:` lê só os primeiros nomes até o limite da busca. As carregadas antes de uma pausa contam no limite quando o reply continua (`loadedBefore`), mesmo a que saiu da Tool depois, e o orçamento de contexto da retomada conta as definições que ela declara desde a primeira chamada. Cada busca é um passo do Run (ADR-0036).
- **Os tetos de 40 e de 128 valem por geração** (decisão do orquestrador na #1404, revisão Codex, rodada 3). Eles contam o que está declarado ao modelo, porque existem para limitar o tamanho da requisição. A retomada da mesma geração (pausa por aprovação, uma ou várias) herda tudo o que foi carregado antes, inclusive a operação que saiu da Tool depois. Uma geração que recomeça do início começa do zero e não declara nada da anterior: o transcript descartado por mudança das permissões ou da memória, o redo depois de recusa do gate e a nova tentativa da activity. O custo total do Run fica limitado pelos passos acumulados de todas as tentativas (ADR-0036), já que cada busca é um passo. Um contador cumulativo persistido no Run foi recusado de propósito: pediria uma coluna nova e só repetiria o que o limite de passos já garante.
- **Três superfícies, cada uma com a sua regra no `policy`, relida a cada busca e a cada chamada.**
  1. *O que o agent executa:* só as operações das Tools que valem na Room (`listRoomTools` → `toolRefusalInRoom`), lidas a cada busca no mesmo instantâneo da versão das permissões (`readOperationSearchScope`). Versão diferente e a busca não carrega nada.
  2. *O que existe e não vale nesta Room (D5(a)):* de uma Tool da agent version, ativa, com audiência que o agent alcança na Room, a operação desligada pelo Owner ou a Tool cuja conta precisa ser reconectada, com o motivo e quem resolve, nunca o esquema (`unavailableOperationReason`). Tool de uma Collection que a Room não tem não é nomeada: as pessoas da Room não são, necessariamente, a sua audiência.
  3. *Tools do workspace que o agent não tem (D5(b)):* só o nome, e que o agent pode pedi-la aos Owners com `request_tool` (#1405), que a busca carrega junto com a sugestão e que relê esta mesma regra ao pedir. Só quando quem pediu o Run e toda pessoa ativa da Room veem as Tools do workspace pelo nome, como quem escolhe as Tools de um agent (`canCreateAgent`, `listAgentToolChoices`); só Tool ativa com audiência do workspace; nunca num Run que uma Routine pediu (`canSuggestToolInRoom`). Qualquer outro caso não recebe nada, como uma Tool que não existe (regra do 404).
- **Observabilidade.** `find_operations` mede o desfecho (`loaded`, `none`, `limit_reached`, `not_available`) como toda tool, em `agora.tool.calls` e no span; a chamada pelo nome mede como `find_operations`. As carregadas por Run seguem em `agora.run.tools.loaded.count` (#1403). Nunca a consulta, que pode ter texto da Room.
- **Cache.** O começo da requisição (núcleo e instruções) fica igual no Run; as definições carregadas entram depois, só por acréscimo (OpenAI `additional_tools`, Anthropic `tool_addition`, a lista inteira no DeepSeek, que perde o cache uma vez por carga).

## Alternativas rejeitadas

- **Busca nativa de cada provedor (Anthropic `tool_search_tool_*`, OpenAI hospedada):** manda todas as definições a cada chamada, deixa o DeepSeek sem busca, não sabe dizer "existe, não vale aqui" e não roda no falso dos testes. O modo da OpenAI executado pelo cliente fica atrás da porta, se um eval pedir.
- **Só um teto duro de operações:** o agent perde operações sem saber.
- **Sempre adiar quando há Tool:** agents pequenos pagariam a chamada a mais da busca.
- **Exigir `select:` e deixar o "not found" do pi:** o modelo vê o nome na instrução, chama e fica num beco sem saída.
- **Mostrar Tools do workspace a quem pediu, sem olhar a Room:** a resposta do agent é lida pela Room inteira, e uma pessoa que não vê as Tools ficaria sabendo de uma.
- **Embeddings:** dependência nova e resultado não determinístico, antes de um eval mostrar que o BM25 erra.

## Consequências e riscos

- Cada busca custa uma chamada a mais ao modelo. A qualidade com modelos reais só aparece no eval (fatia 5, hitl), antes de o fundador ligar por padrão.
- A carga pelo nome depende do texto "Tool X not found" do pi 1.1.0: o teste do adaptador fixa a forma, e uma versão nova do pi que o mude falha ali.
- Uma operação que deixa de valer no meio do Run continua declarada, e a chamada responde o aviso fixo de hoje.
- Reabre esta decisão: um eval que mostre a busca errando (embeddings ou o modo da OpenAI pelo cliente), um provedor com limite abaixo de 128, ou o pi mudar a carga no meio do Run.

## Como é conferido

`packages/domain/src/modules/runs/operation-search.int.test.ts` (300 operações declaram só o núcleo e carregam o que a busca acha; abaixo do limiar e sem a feature nada muda; chamada pelo nome carrega; escrita achada pela busca pede aprovação e a pausa a mantém carregada; Tool pessoal sem conta pede a conexão; dois workspaces; operação desligada nomeada como indisponível; Tool retirada depois da busca; Tool de Collection fora da Room nunca nomeada; Tool que o agent não tem nomeada só quando a Room inteira a vê, e não depois que entra quem não vê, nem num Run de Routine; limite de 40 contando as carregadas antes da pausa), `packages/domain/src/modules/runs/operation-search.unit.test.ts` (BM25 e `select:`), `packages/domain/src/modules/policy/can-search-tool-operations.unit.test.ts` (as duas regras do `policy`) e `packages/domain/src/adapters/pi/tools-loaded.adapter.int.test.ts` (a chamada pelo nome carrega com o provedor falso, e sem `whenUndeclared` continua desconhecida).
