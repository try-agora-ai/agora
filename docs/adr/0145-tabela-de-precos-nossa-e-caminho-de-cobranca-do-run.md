# ADR-0145: O custo de cada chamada ao modelo sai de uma tabela de preços nossa, versionada, e o Run guarda o caminho de cobrança que usou

Status: proposta
Data: 2026-11-24
Origem: #1313, primeira fatia da cobrança por créditos (discovery `~/brain/20-agora/agora/raw/2026-11-24-discovery-billing.md`, §1 e §9, fatia 1; rodada 2 de mercado, §A.3 e §D). Emenda o ADR-0038 (o que o Run grava) e o ADR-0076 (o caminho pela assinatura só no span). Emendado pelo [ADR-0153](0153-minutos-da-call-por-janela-e-saida-por-falta-de-credito.md) (#1339): os preços por minuto da call e da reunião, e os multiplicadores de voz e de reunião lidos também pela API.

## Contexto

A cobrança por créditos vai debitar o custo real de cada uso vezes um multiplicador. Hoje o custo do Run vem da tabela de preços do pi (`message.usage.cost.total`, `@earendil-works/pi-ai` 1.1.0). Isso tem três problemas:

- Atualizar o pi muda o que um Run custa sem ninguém decidir, e não há versão do preço para auditar.
- Os quatro modelos que o pi 1.1.0 não conhece (`gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra`, `claude-fable-5-2`) rodam como outro modelo da família ([ADR-0141](0141-gateway-de-llm-auto-hospedado.md)) e eram cobrados pelo preço desse outro. Pela página de cada provedor, em 2026-11-24, o Terra sai pela metade do Sol, e o Astra 6.2 e o Fable 5.2 custam 20% menos que os modelos em que rodam.
- O caminho pelo qual a chamada é paga (a chave de API do Ágora ou a assinatura do workspace, ADR-0076) só aparece no span. O banco não sabe que um Run pela assinatura não nos custou o que o `cost_micro_usd` diz.

## Decisão

- **A tabela é nossa.** `packages/domain/src/adapters/llm-gateway/model-prices.ts`, ao lado do catálogo (ADR-0141), dá por modelo o preço de entrada, de cache lido, de cache escrito e de saída, em US$ por milhão de tokens, e as faixas por tamanho do prompt. Cada linha cita a página do provedor e a data da leitura. A versão da tabela (`MODEL_PRICES_VERSION`, uma data) muda com qualquer preço.
- **A fórmula é a dos provedores, e a mesma do pi.** A faixa é escolhida pelo prompt inteiro da chamada (entrada, cache lido e cache escrito) e vale para todos os tokens dela: acima de 272 mil na OpenAI, acima de 100 mil no Claude Haiku 5.5. A escrita no cache de uma hora custa o dobro da entrada. O raciocínio já está dentro da saída.
- **Quem está na tabela:** o catálogo por chave de API, os modelos da assinatura (o Run por ela grava o custo equivalente, como antes) e os três aposentados da #1309 (GPT-5, GPT-5 mini, GPT-4.1), só para o Run que começou neles antes da migração terminar com custo. Os Runs antigos não precisam de preço: o custo deles já está gravado.
- **Modelo sem preço não roda.** O `AgentRuntime` do pi recusa ser criado, nomeando os modelos, quando falta preço a algum modelo do catálogo, da assinatura ou do que o serviço chama por conta própria pelo mesmo runtime (no `run-worker`, a memória da Room). O Output Checker e o juiz e as notas da call têm adaptadores próprios da OpenAI e ainda não são precificados; entram com os eventos de uso fora do Run (fatia 3a). Na hora da chamada, um modelo fora da tabela é indisponível, sem chegar ao provedor. Modelo novo entra no catálogo junto com o preço.
- **O pi só confere.** Um teste compara o nosso custo com o do pi em todo modelo que o pi conhece, com tolerância de um milionésimo de dólar. As divergências ficam listadas no teste com a fonte; hoje há uma: o cache lido do Claude Sonnet 5.5 custa US$ 0,10 (página da Anthropic), e o pi diz 0,20. Se o pi passar a concordar, o teste falha e a exceção sai.
- **DeepSeek pelo preço de pico.** O DeepSeek cobra o preço cheio no pico (01:00–04:00 e 06:00–10:00 UTC, dias úteis) e metade no resto do tempo. O Run não sabe em que janela foi cobrado, então conta o pico: o custo nunca fica abaixo do real.
- **O Run guarda o caminho de cobrança.** Cada chamada relata no uso o caminho que de fato tomou (`billingPath`: `api` ou `subscription`) e a versão do preço (`priceVersion`). A coluna nova `run.billing_path` (migration 0100, com check dos dois valores) recebe o caminho ao fim de cada tentativa, junto do gasto (ADR-0038). Fica vazia num Run que nunca chamou o modelo e nos Runs anteriores. Isso emenda o ADR-0076, que dizia "não há coluna nova no banco".
- **A versão do preço vai no span** da chamada, em `agora.price.version`, ao lado do custo (`agora.gen_ai.cost_usd`), que passa a ser o nosso. Nenhum conteúdo entra.
- **O multiplicador fica em configuração** (decisão do fundador de 2026-11-24, revista em 90 dias): `BILLING_MULTIPLIER`, 3 por padrão, de 1 a 10, com sobrescrita opcional por tipo de uso (`BILLING_MULTIPLIER_TEXT`, `_VOICE`, `_MEETING`). Nesta fatia ele só é lido e validado no `run-worker`. Nenhum crédito é debitado. Quando o débito vier (fatias 2 e 4), cada evento de uso grava o multiplicador e a versão da tabela que usou, e mudar o número vale só para os eventos seguintes.

## Alternativas rejeitadas

- **Continuar com a tabela do pi e só corrigir os stand-ins:** o preço continuaria mudando com a versão de uma biblioteca de terceiro, e a regra do repo pede que o que pode ser trocado fique atrás de uma interface nossa.
- **Ler o custo do log do gateway (Antirion):** só cobre o caminho pela chave de API, e chega depois do Run. Serve para conciliar, não para parar um Run sem saldo.
- **Tabela no banco, editável pelo operador:** dá para mudar sem deploy, mas perde a revisão no pull request e a fonte ao lado do número. Fica para quando os preços mudarem com frequência.
- **Preço do DeepSeek pela hora da chamada:** depende de feriados chineses e do relógio do provedor; o erro de contar o pico é para cima, nunca para baixo.

## Consequências e riscos

- Mudar um preço é um pull request que muda a versão. Esquecer de mudar a versão deixa o span com a data antiga; a revisão confere.
- Um modelo que o provedor reprecifica sem aviso fica com o preço velho até alguém atualizar a tabela. A conciliação com a fatura (fatia 11) mede o erro.
- Um agent num modelo que não está na tabela para de responder ("model unavailable"). Depois da #1309 não deve haver nenhum.
- O custo dos Runs nos stand-ins cai a partir desta versão; os Runs antigos guardam o custo com que rodaram.

## Como é conferido

- **Tabela e faixas:** preço próprio dos stand-ins, faixa no limite exato, escrita de uma hora, cobertura do catálogo e da assinatura, erro de partida (`model-prices.unit.test.ts`).
- **Contra o pi:** todo modelo que o pi conhece, em quatro chamadas (típica, faixa longa da OpenAI, faixa do Haiku, escrita de uma hora), e a divergência listada (`pi-prices.unit.test.ts`).
- **Runtime:** custo nosso, versão e caminho no uso; modelo sem preço indisponível sem chamar o provedor; partida recusada (`pi-agent-runtime.adapter.int.test.ts`); caminho pela assinatura (`subscription-runtime.adapter.int.test.ts`); partida do `run-worker` com o modelo da memória (`agent-runtime.unit.test.ts`).
- **Run:** o caminho gravado por API, pela assinatura e vazio sem chamada, lido por Manage → Runs (`generate-run-reply.int.test.ts`); migration (`migrate.int.test.ts`).
- **Span:** versão do preço (`trace-model-call.unit.test.ts`).
- **Multiplicador:** padrão, sobrescrita por tipo e valores recusados (`config.unit.test.ts`).
