# ADR-0141: Os Runs por chave de API chegam aos provedores pelo Vercel AI Gateway, gerenciado, atrás das nossas portas

Status: proposta
Data: 2026-11-23
Origem: #1225 (pedido do fundador de 2026-11-22, retomado em 2026-11-23); troca do gateway na #1300 (decisão do fundador de 2026-11-23)

## Contexto

O catálogo de modelos dos agents era uma lista fixa da OpenAI, e o runtime chamava a OpenAI direto com `OPENAI_API_KEY`. O fundador quer oferecer a família 6 para cima da OpenAI, os principais modelos da Anthropic e os do DeepSeek, com as chaves dele, num lugar só, sem pagar o token a um intermediário.

A primeira versão desta proposta (#1225) usava o Antirion, um gateway OSS em Rust, operado por nós como serviço `llm-gateway` no staging. Em 2026-11-23 o fundador o trocou pelo [Vercel AI Gateway](https://vercel.com/docs/ai-gateway), gerenciado (#1300). Motivo: na v0 não queremos operar um serviço a mais. O Antirion rodava como root, tinha console público e era um projeto 0.1.x de um mantenedor.

## Decisão

- **O gateway fica atrás das nossas portas.** Nenhum código nosso importa um pacote do Vercel. O gateway fala as APIs dos próprios provedores, todas na mesma base `https://ai-gateway.vercel.sh`: Responses da OpenAI (`/v1/responses`), Messages da Anthropic (`/v1/messages`) e Chat Completions para o DeepSeek (`/v1/chat/completions`). Por isso o runtime continua o do pi ([ADR-0076](0076-assinaturas-internas-pelo-pi.md)), só com outro endereço e outra chave. Duas peças mudam, ambas adaptadores: o `AgentRuntime` do pi (`createPiAgentRuntime({ gateway })`) e um `ModelProvider` novo (`createGatewayModels`), que lê `GET /v1/models` do gateway.
- **As chaves são as do fundador (BYOK).** Ele cadastra as chaves dos provedores no painel do Vercel, e o token é cobrado pelo provedor, sem markup. Duas condições do Vercel valem como configuração do staging:
  - O BYOK exige saldo de créditos positivo, mesmo sem gastá-lo. Sem saldo, a resposta é 402.
  - O fallback para as chaves do próprio Vercel vem ligado. Ele fica **desligado** ("Fallback to Vercel Keys"), senão uma chave do fundador que falhe passa a usar as do Vercel, cobradas dos créditos. Com o fallback desligado, o Vercel cobra US$ 0,20 por 1.000 requisições BYOK.
- **O catálogo é nosso; o gateway só o estreita.** A lista de modelos, com ids e nomes conferidos na documentação de cada provedor, fica em `packages/domain/src/adapters/llm-gateway/model-catalog.ts`.
  - O gateway nomeia cada modelo como `provedor/modelo`, por exemplo `openai/gpt-6-luna`, `anthropic/claude-opus-5.5` e `deepseek/deepseek-v4.1-flash`. A tradução fica no adaptador (`gatewayModelId`, em `gateway-models.ts`), e o resto do código só vê os ids do catálogo. O pi também recebe o id do catálogo e escolhe por ele o transporte e os limites; só o corpo da chamada leva o id do gateway (`onPayload`).
  - O `GET /v1/models` do Vercel lista o catálogo inteiro dele, para qualquer conta. Por isso a listagem usa a chave e `?include_availability`, e o catálogo mostra só os modelos com `model_eligibility.status` igual a `eligible` e, quando o Vercel a informa, `request_context_availability` igual a `available`. A elegibilidade é calculada pelo Vercel a partir das chaves BYOK guardadas, das allowlists e do plano. A disponibilidade diz se ele admite uma requisição agora (saldo, limite).
  - Manage → Models mostra cada provedor como pronto, não configurado (nenhum modelo dele elegível) ou fora do ar (o gateway não respondeu).
- **O que passa pelo gateway:** os modelos do catálogo, por chave de API. **O que não passa:**
  - a assinatura (Codex e Anthropic por OAuth, ADR-0076 e [ADR-0133](0133-assinatura-codex-no-cofre-por-device-code.md)), que continua direta;
  - os modelos aposentados (GPT-5, GPT-5 mini, GPT-4.1, GPT-5.6 Luna), que saem da oferta mas continuam rodando nos agents que já os usam, direto na OpenAI com `OPENAI_API_KEY`;
  - os outros usos da OpenAI (Output Checker, notas de reunião, classificador de proatividade, voz e transcrição da call), que ficam como estão.
- **Modelo coberto pela assinatura nas duas formas (#1292, proposta; o padrão por API foi decidido pelo fundador em 2026-11-23).**
  - Num workspace com a assinatura ligada, um modelo que ela cobre e que o catálogo por chave de API também oferece (GPT-6 Luna, GPT-6 Sol, GPT-6 Astra, GPT-6.1 Sol) aparece duas vezes: com o id puro, por chave de API (pelo gateway quando há gateway), e como `subscription:<id>`, pela assinatura. Antes a assinatura escondia a forma por API.
  - Quem configura o agent escolhe a forma, e a versão a guarda em `agent_version.model_access` (`api` ou `subscription`), ao lado de `model`, que continua com o id do provedor.
  - Uma versão escrita antes da #1292 fica com `null` e segue a regra antiga: a assinatura quando o workspace tem uma para o modelo, a chave de API senão. Assim nenhum agent muda de caminho sozinho.
  - Decisão do fundador (2026-11-23): o GPT-6 Luna por chave de API aparece em Manage → Models, na linha do provedor, e é o padrão do agent novo também num workspace com a assinatura ligada. O "Automatic" resolve para ele sempre que o gateway (ou, sem gateway, a chave da OpenAI) serve o modelo, e só cai no GPT-6 Luna da assinatura quando a forma por API não existe. Motivo: o gateway vale para todo workspace e não depende da conta de uma pessoa continuar conectada.
  - Cada forma tem o próprio switch em Manage → Models. A assistência do Ágora (editor de Skill, Write with AI) segue a regra antiga.
- **Voltar ao caminho direto é só configuração.** Com `LLM_GATEWAY_URL` (`https://ai-gateway.vercel.sh`) e `LLM_GATEWAY_API_KEY` na `api` e no `run-worker`, o catálogo e os Runs passam pelo gateway. Sem as duas, tudo funciona como antes do gateway: catálogo só da OpenAI, chamada direta com `OPENAI_API_KEY`. Uma sem a outra impede a partida. `OPENAI_MODELS` só estreita o catálogo direto.
- **Conteúdo fora do log do gateway.** A regra do repo (conteúdo de Room fora de logs e telemetria, ADR-0014) vale no gateway. O Vercel apaga o prompt e a resposta assim que a requisição termina ("immediately and permanently deleted after requests are completed", [ZDR](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr)). Ele guarda só metadados (modelo, provedor, tokens, custo, duração), e os detalhes de roteamento ficam 30 dias em Logs ([FAQ](https://vercel.com/docs/ai-gateway/faq)). O que o provedor faz com os dados segue a conta do fundador em cada um, como no caminho direto: o "Disallow Prompt Training" do Vercel não vale para BYOK. O zero data retention do lado do provedor é opcional no Vercel, e o código não o liga. Ligado no time inteiro, ele pula as chaves BYOK que não forem marcadas como ZDR e tira o Claude Fable, que nenhum provedor oferece com ZDR.
- **Falha do gateway separada da falha do provedor.** O Vercel não marca qual erro veio do provedor. O erro dele mesmo vem como `{"error":{"type","message"}}`, com um tipo da lista dele: `invalid_request_error`, `authentication_error`, `insufficient_funds`, `quota_for_entity_exceeded`, `customer_verification_required`, `permission_denied`, `rate_limit_exceeded`, `model_not_found`, `no_providers_available`, `no_zdr_providers_available`. O erro do provedor vem "com o corpo do próprio provedor" ([rate limits](https://vercel.com/docs/ai-gateway/rate-limits)). O `AgentRuntimeError` traz `failedAt: "gateway" | "provider"`, decidido assim:
  - sem resposta, é o gateway fora do ar (pode tentar de novo);
  - uma recusa com um desses tipos, e sem o `type: "error"` no topo que a Anthropic usa, é do gateway, com o status dele;
  - outra recusa, ou um stream que abriu e falhou, é do provedor, com o status dele.
  - Do corpo, só o `error.type` é lido; a mensagem pode ecoar a conversa e não entra no erro.
  - A telemetria registra `error.type` `gateway_unreachable` ou `gateway_<status>` para o gateway e o status do provedor para o provedor. O span da chamada ganha `agora.model.route` (`gateway` ou `direct`) e o provedor do modelo em `gen_ai.provider.name`.
- **Modelos mais novos que o pi 1.1.0.** O pi não conhece `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` nem `claude-fable-5-2`. Cada um roda como o modelo da mesma família que o pi conhece (transporte, janela de contexto e limite de saída), com o próprio id. A documentação dá janelas maiores; ficamos com as do pi de propósito, porque janela maior custa mais por Run. Atualizar o pi corrige isso.

## Alternativas rejeitadas

- **Antirion, auto-hospedado (a primeira versão desta proposta, #1225):** é um serviço a mais para operar, rodava como root com console público e é um projeto 0.1.x de um mantenedor. A troca para o Vercel mudou o adaptador em quatro pontos: o id do modelo, a listagem por elegibilidade, o critério de falha do gateway e o fim do cabeçalho `x-antirion-log-content`. O serviço `llm-gateway` foi desligado no staging (#1246); apagar o serviço e o volume fica com o fundador.
- **OpenRouter:** o fundador não quer o modo de créditos; a chave e a cobrança passariam por um terceiro.
- **Um adaptador nosso por provedor, sem gateway:** chaves espalhadas pelos serviços nossos e nenhuma visão única de custo e de falha; o pi já fala as três APIs, mas as chaves teriam de estar no `run-worker`.
- **LiteLLM ou Bifrost auto-hospedados:** os mesmos custos de operação do Antirion.

## Consequências e riscos

- **Fornecedor externo no caminho:** com o Vercel fora do ar, nenhum Run por chave de API responde, e o catálogo fica vazio enquanto ele não volta (a tela diz que o gateway não respondeu). A assinatura e os modelos aposentados continuam. A saída é tirar as duas variáveis (caminho direto) ou trocar o gateway por outro que fale as mesmas APIs.
- **Id do modelo é contrato com o Vercel:** um id que ele renomeie some do catálogo, e o teste do mapeamento não percebe. A tabela `GATEWAY_IDS` foi conferida no `GET /v1/models` em 2026-11-23.
- **O critério de falha do gateway é inferido.** Um tipo novo de erro do Vercel passa a ler como do provedor até entrar na lista. O Run real no staging confere os casos de chave, saldo e modelo.
- **Custo:** saldo mínimo de créditos e US$ 0,20 por 1.000 requisições BYOK com o fallback desligado. Nenhum serviço nosso a mais.
- **Limites:** o Vercel não publica números. O tier gratuito tem limite menor por modelo, e o tier pago (com crédito comprado) tira esses limites; os limites do próprio provedor continuam.
- **DeepSeek com raciocínio:** o pi lê `reasoning_content`, `reasoning` e `reasoning_text` do Chat Completions. O Run real no staging confere o formato que o Vercel devolve.

## Como é conferido

- **Adaptador, contra um gateway simulado no formato do Vercel** (`packages/domain/src/testing/fakes/llm-gateway.ts`):
  - `gateway-models.adapter.int.test.ts` confere o catálogo estreitado pela elegibilidade, modelo listado mas não elegível, o estado por provedor, gateway fora do ar, e todo modelo do catálogo com id do gateway sob o próprio provedor;
  - `gateway-runtime.adapter.int.test.ts` confere o runtime: OpenAI, Anthropic e DeepSeek com o id do gateway, tool call em streaming, modelo mais novo que o pi, recusa do gateway (modelo não servido, saldo, permissão, chave), falha do provedor da OpenAI e da Anthropic, gateway fora do ar, modelo aposentado direto e modelo não elegível indisponível.
- **As duas formas (#1292):**
  - listagem com e sem assinatura, padrão do agent novo, criar e editar guardando a forma, versão anterior à #1292 mantendo o caminho (`models.unit.test.ts`, `model-access.int.test.ts`, `subscription-models.adapter.int.test.ts`);
  - Run por API no gateway e por assinatura fora dele (`gateway-runtime.adapter.int.test.ts`);
  - forma no contexto do Run (`run-context.int.test.ts`) e cobrança no span (`traced-agent-runtime.int.test.ts`).
- **Configuração:** as duas variáveis, ambas ou nenhuma, na `api` e no `run-worker`.
- **Telemetria:** provedor, via e tipo de erro no span, sem conteúdo.
- **Tela:** estado de cada provedor e busca em Manage → Models; modelos agrupados por provedor, com busca, no editor do agent.
- **Staging (#1300):** um Run real por provedor configurado, com streaming e tool, visto nos Logs do Vercel, e a volta ao caminho direto sem as duas variáveis. Fica registrado na issue.
