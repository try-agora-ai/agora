# ADR-0141: Os Runs por chave de API chegam aos provedores por um gateway de LLM auto-hospedado, o Antirion, atrás das nossas portas

Status: proposta
Data: 2026-11-23
Origem: #1225 (pedido do fundador de 2026-11-22, retomado em 2026-11-23)

## Contexto

O catálogo de modelos dos agents era uma lista fixa da OpenAI, e o runtime chamava a OpenAI direto com `OPENAI_API_KEY`. O fundador quer oferecer a família 6 para cima da OpenAI, os principais modelos da Anthropic e os do DeepSeek, com as chaves dele, num lugar só, sem o modo de créditos do OpenRouter. Decisão dele (2026-11-23): o [Antirion](https://github.com/eliasbiondo/antirion) (gateway de LLM em Rust, Apache 2.0, v0.1.1, auto-hospedado) como serviço `llm-gateway` no staging, com as chaves dos provedores cadastradas por ele no console do gateway.

## Decisão

- **O gateway fica atrás das nossas portas.** Nenhum código nosso importa nada do Antirion. O gateway fala as APIs dos próprios provedores (Responses da OpenAI, Messages da Anthropic, Chat Completions para o DeepSeek), então o runtime continua o do pi ([ADR-0076](0076-assinaturas-internas-pelo-pi.md)), só com outro endereço e outra chave. Duas peças mudam, ambas adaptadores: o `AgentRuntime` do pi (`createPiAgentRuntime({ gateway })`) e um `ModelProvider` novo (`createGatewayModels`), que lê `GET /v1/models` do gateway.
- **O catálogo é nosso; o gateway só o estreita.** A lista de modelos, com ids e nomes conferidos na documentação de cada provedor, fica em `packages/domain/src/adapters/llm-gateway/model-catalog.ts`. No gateway, cada modelo é um Model com o id do catálogo como nome. O catálogo mostra só os modelos que o gateway tem; um Model do gateway fora do catálogo não aparece. Manage → Models mostra cada provedor como pronto, não configurado (o gateway não tem modelo dele) ou fora do ar (o gateway não respondeu).
- **O que passa pelo gateway:** os modelos do catálogo, por chave de API. **O que não passa:** a assinatura (Codex e Anthropic por OAuth, ADR-0076 e [ADR-0133](0133-assinatura-codex-no-cofre-por-device-code.md)), que continua direta; os modelos aposentados (GPT-5, GPT-5 mini, GPT-4.1, GPT-5.6 Luna), que saem da oferta mas continuam rodando nos agents que já os usam, direto na OpenAI com `OPENAI_API_KEY`; e os outros usos da OpenAI (Output Checker, notas de reunião, classificador de proatividade, voz e transcrição da call), que ficam como estão.
- **Modelo coberto pela assinatura nas duas formas (#1292, proposta; o padrão por API foi decidido pelo fundador em 2026-11-23).** Num workspace com a assinatura ligada, um modelo que ela cobre e que o catálogo por chave de API também oferece (GPT-6 Luna, GPT-6 Sol, GPT-6 Astra, GPT-6.1 Sol) aparece duas vezes: com o id puro, por chave de API (pelo gateway quando há gateway), e como `subscription:<id>`, pela assinatura. Antes a assinatura escondia a forma por API. Quem configura o agent escolhe a forma, e a versão a guarda em `agent_version.model_access` (`api` ou `subscription`), ao lado de `model`, que continua com o id do provedor. Uma versão escrita antes da #1292 fica com `null` e segue a regra antiga: a assinatura quando o workspace tem uma para o modelo, a chave de API senão. Assim nenhum agent muda de caminho sozinho. Decisão do fundador (2026-11-23): o GPT-6 Luna por chave de API aparece em Manage → Models, na linha do provedor, e é o padrão do agent novo também num workspace com a assinatura ligada. O "Automatic" resolve para ele sempre que o gateway (ou, sem gateway, a chave da OpenAI) serve o modelo, e só cai no GPT-6 Luna da assinatura quando a forma por API não existe. Motivo: o gateway vale para todo workspace e não depende da conta de uma pessoa continuar conectada. Cada forma tem o próprio switch em Manage → Models. A assistência do Ágora (editor de Skill, Write with AI) segue a regra antiga.
- **Nível de raciocínio por agent (#1302, proposta; padrão `low` decidido pelo fundador em 2026-11-23).** Na prova do staging, todo Run tinha `output_reasoning=0`: o runtime não passava nível ao pi, e o pi mandava ao DeepSeek `thinking: {type: disabled}`. Agora cada versão do agent guarda `agent_version.reasoning_level` (`off`, `low`, `medium`, `high`; as versões anteriores ficam `low`), quem configura o agent o escolhe no editor, e o Run o passa ao pi como `thinkingLevel`. O pi traduz para o formato de cada API, igual nos três caminhos (direto, gateway, assinatura): `reasoning.effort` na Responses da OpenAI e do Codex, `thinking: {type: enabled}` com `reasoning_effort` no Chat Completions do DeepSeek, e thinking adaptativo com o esforço na Messages da Anthropic (no Claude 5.5, como mensagem de sistema de esforço). Antes de chamar, o runtime ajusta o nível ao modelo com o `clampThinkingLevel` do pi: um modelo que não raciocina roda sem raciocínio, e um nível que o modelo não tem vira o mais próximo que ele tem, subindo primeiro (o DeepSeek Flash em `medium` roda em `high`; o Claude 5.5, que não desliga o raciocínio, em `off` roda em `low`). O Run não falha por isso. O texto do raciocínio fica só no transcript de um Run pausado, que o reenvia ao modelo; não vai para a Room, para logs nem para a telemetria. Só a contagem vai, em `gen_ai.usage.reasoning.output_tokens` no span. Os tokens de raciocínio já estão dentro dos de saída que o provedor cobra, então o custo e a tela de uso não mudam. A assistência do Ágora (memória, Metis no editor, Write with AI) não passa nível e roda em `off`, como antes.
- **Voltar ao caminho direto é só configuração.** Com `LLM_GATEWAY_URL` e `LLM_GATEWAY_API_KEY` na `api` e no `run-worker`, o catálogo e os Runs passam pelo gateway. Sem as duas, tudo funciona como antes do gateway: catálogo só da OpenAI, chamada direta com `OPENAI_API_KEY`. Uma sem a outra impede a partida. `OPENAI_MODELS` só estreita o catálogo direto.
- **Conteúdo fora do log do gateway.** A regra do repo (conteúdo de Room fora de logs e telemetria, ADR-0014) vale no gateway:
  - na configuração do `llm-gateway`, `policies.observability.content.enabled: false` e `zero_data_retention: true`, os dois em `locked`, para nenhum nível nem requisição religá-los;
  - `request_logs.content.log_upstream_error_bodies` fica no padrão, `false`, e o sink `stdout` sem `include_content`;
  - o runtime manda `x-antirion-log-content: false` em toda chamada. No Antirion, esse `false` vale sempre, então uma política alterada por engano não começa a guardar a conversa.
- **Falha do gateway separada da falha do provedor.** O Antirion marca o erro que veio do provedor com `x-antirion-upstream-status`. O `AgentRuntimeError` ganha `failedAt: "gateway" | "provider"`: sem resposta é o gateway fora do ar (pode tentar de novo); uma recusa sem esse cabeçalho é do próprio gateway (chave, modelo sem deployment, limite), com o status dele; com o cabeçalho, é do provedor, com o status do provedor. A telemetria registra `error.type` `gateway_unreachable` ou `gateway_<status>` para o gateway e o status do provedor para o provedor, e o span da chamada ganha `agora.model.route` (`gateway` ou `direct`) e o provedor do modelo em `gen_ai.provider.name`. Nenhum texto da resposta entra no erro.
- **Modelos mais novos que o pi 1.1.0.** O pi não conhece `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` nem `claude-fable-5-2`. Cada um roda como o modelo da mesma família que o pi conhece (transporte, janela de contexto e limite de saída), com o próprio id. A documentação dá janelas maiores; ficamos com as do pi de propósito, porque janela maior custa mais por Run. Atualizar o pi corrige isso.

## Prova (2026-11-23, local)

O Antirion v0.1.1 (`ghcr.io/eliasbiondo/antirion@sha256:d4617950bd053770b93892f733932924f61d56a92acd67012dbeb0d36994db90`) rodou em Docker, com a configuração acima, entre o runtime real e provedores simulados. Resultados:

- modelo da OpenAI com tool call em streaming (a chamada da tool, o resultado de volta ao provedor, a resposta final);
- Anthropic e DeepSeek em streaming;
- modelo sem deployment como recusa do gateway (404, não tenta de novo);
- 503 do provedor como falha do provedor;
- `GET /v1/models` estreitando o catálogo.

No log de requisições (API de admin) e no log do contêiner não apareceu o texto marcado da conversa. No controle, com `content.enabled: true`, o mesmo texto apareceu no log. O Run real por provedor no staging fica para depois de o fundador cadastrar as chaves.

## Alternativas rejeitadas

- **OpenRouter:** o fundador não quer o modo de créditos; a chave e a cobrança passariam por um terceiro.
- **Um adaptador nosso por provedor, sem gateway:** chaves espalhadas pelos serviços nossos e nenhuma visão única de custo e de falha; o pi já fala as três APIs, mas as chaves teriam de estar no `run-worker`.
- **LiteLLM ou Bifrost:** mais pesados (Python, ou mais memória e CPU, pelo benchmark do Antirion), sem vantagem para o volume do staging.

## Consequências e riscos

- **Projeto novo:** v0.1.1, um mantenedor. A imagem fica fixada por versão e digest; atualizar é uma mudança revisada. Se o projeto parar, a saída é tirar as duas variáveis (caminho direto) ou trocar o gateway por outro que fale as mesmas APIs.
- **Ponto único de falha:** com o gateway fora do ar, nenhum Run por chave de API responde, e o catálogo fica vazio enquanto ele não volta (a tela diz que o gateway não respondeu). A assinatura e os modelos aposentados continuam.
- **Nome do Model é contrato:** um Model no gateway com nome diferente do id do catálogo não aparece. O roteiro do staging diz como nomear.
- **Custo:** um serviço a mais no staging, pequeno (o Antirion ocupa dezenas de MiB parado).
- **DeepSeek com raciocínio:** o pi manda e lê `reasoning_content` no formato do DeepSeek; a prova local cobriu só resposta de texto. O Run real no staging confere.
- **Raciocínio custa (#1302):** `low` aumenta a saída e a latência de todo Run em relação a antes, quando o raciocínio estava desligado. Quem quiser o comportamento antigo escolhe `off` no agent.

## Como é conferido

- **Unidade e adaptador:** catálogo estreitado pelo gateway, estado por provedor, gateway fora do ar (`gateway-models.adapter.int.test.ts`); runtime contra um gateway simulado: OpenAI, Anthropic e DeepSeek, tool call, modelo mais novo que o pi, modelo desconhecido, falha do provedor, gateway fora do ar, modelo aposentado direto e provedor sem gateway indisponível (`gateway-runtime.adapter.int.test.ts`).
- **As duas formas (#1292):** listagem com e sem assinatura, padrão do agent novo, criar e editar guardando a forma, versão anterior à #1292 mantendo o caminho (`models.unit.test.ts`, `model-access.int.test.ts`, `subscription-models.adapter.int.test.ts`); Run por API no gateway e por assinatura fora dele (`gateway-runtime.adapter.int.test.ts`); forma no contexto do Run (`run-context.int.test.ts`) e cobrança no span (`traced-agent-runtime.int.test.ts`).
- **Nível de raciocínio (#1302):** formato enviado por provedor e caminho, nível ajustado ao modelo, contagem dos tokens e texto do raciocínio fora da resposta (`reasoning-level.adapter.int.test.ts`); padrão `low`, escolha guardada na versão, edição e restauração (`reasoning-level.int.test.ts`); nível no contexto do Run (`run-context.int.test.ts`); rota (`agents.routes.int.test.ts`); contagem no span (`trace-model-call.unit.test.ts`); seletor no editor (`agent-builder.test.tsx`).
- **Configuração:** as duas variáveis, ambas ou nenhuma, na `api` e no `run-worker`.
- **Telemetria:** provedor, via e tipo de erro no span, sem conteúdo.
- **Tela:** estado de cada provedor e busca em Manage → Models; modelos agrupados por provedor, com busca, no editor do agent.
