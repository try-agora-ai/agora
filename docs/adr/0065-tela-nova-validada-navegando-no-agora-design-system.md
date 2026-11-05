# ADR-0065: A tela nova é montada e aprovada, navegável, no `agora-design-system`, e o pen.dev e o Figma saem do fluxo

Status: proposta; a aprovação da tela no protótipo antes do código está suspensa na v1 interna (ADR-0079); serifa restrita à marca por decisão direta (ADR-0093); a restrição a Light é ampliada para Light e Dark (ADR-0095)
Data: 2026-10-25
Origem: #407, do épico #83, e decisão do fundador de 2026-10-25 sobre a revisão das jornadas contra o protótipo
Substitui: ADR-0028; ADR-0022 e ADR-0023, no que restava deles

## Contexto

O ADR-0028 manda desenhar a tela nova no pen.dev, revisar o PNG no pull request e sincronizar o Figma depois do staging. Um PNG não mostra o que muda com o papel de quem vê, os passos de um fluxo nem o teclado. O protótipo navegável, no repo `try-agora-ai/agora-design-system`, já tem os mesmos tokens e o mesmo Button da web (revisão das jornadas, seção 5.1). Decisão do fundador, em 2026-10-25: a tela nova é validada por ele navegando no protótipo; o pen.dev sai das telas novas; o Figma e o Code Connect deixam de ser obrigatórios.

## Decisão

- Tela e componente novos são montados no `agora-design-system`, numa branch curta com pull request para a `main` dele. O pull request traz cada estado da issue num endereço próprio, com fixture, a captura de cada estado e o roteiro "Como navegar", com o cenário de cada passo.
- O fundador navega no protótipo rodando e aprova no pull request. O merge fecha a issue de design. A issue de código só começa depois dele, e a diferença entre o código e a tela aprovada é defeito, não escolha do agente.
- O protótipo empresta forma, não regra. Onde ele contradiz um épico, um ADR ou o glossário, valem o épico, o ADR e o glossário, e a contradição é corrigida no protótipo.
- O código da web não é copiado do protótipo. A web reescreve a forma sobre as primitives dela, em `apps/web/src/components/ui`, com as regras do servidor. O componente tem o mesmo nome nos dois repositórios (`MessageBubble`, em `src/components/agora/` no protótipo e em `apps/web/src/components/agora/message-bubble.tsx` na web), e o nome é a ligação entre eles.
- A fonte dos tokens e dos componentes base passa a ser o protótipo, numa revisão fixada, conferida por um check no `bun run verify` (#414). Até a #414, o `check:tokens` atual continua a comparar a web com `design/spike-pen/agora.lib.pen`, e um token muda nos dois lugares.
- A web continua só no modo Light, com os nomes de tokens do shadcn e os papéis do Ágora de `docs/DESIGN.md`.
- O pen.dev sai das telas novas. Os `.pen`, os PNGs e os scripts de `design/` ficam como histórico. As telas do épico #4 já aprovadas (#379, #380 e #381) não são refeitas: o código delas segue os `.pen`, até a tela ser reorganizada pelo padrão novo.
- O Figma e o Code Connect deixam de ser obrigatórios, e a sincronização com o Figma sai do fluxo. Nenhuma issue, skill ou pull request exige o Figma. Quem quiser usá-lo como rascunho ou apresentação pode, mas nada é decidido nem implementado a partir dele. O ADR-0022 e o ADR-0023 ficam substituídos no que restava deles: o sentido Figma → código, o MCP como acesso ao design, o Code Connect e a ligação pelo nome do Figma.

## Alternativas rejeitadas

- **Manter o pen.dev e revisar o PNG (ADR-0028):** a imagem estática não mostra papel, passo nem foco, e a navegação só é vista depois do código.
- **Validar no `apps/web` rodando, sem protótipo:** a tela só existiria depois do código, com o servidor e as migrations. Mudar a forma depois da aprovação custaria uma issue de código.
- **Manter o Figma como documentação viva:** é uma terceira cópia da tela, sincronizada à mão, na cota do MCP. Ninguém a lê para decidir nada.
- **Copiar os componentes do protótipo para a web:** o protótipo tem dados fixos, regras simuladas e um conjunto mais antigo do shadcn (revisão das jornadas, seção 5.1). Copiar traria tudo isso para o produto.
- **Protótipo dentro deste repositório:** o fundador escolheu o repo próprio. O check de paridade, numa revisão fixada, cobre a distância entre os dois.

## Consequências

- A aprovação passa a ver papel, passos e teclado.
- O agente de código lê o componente, o estado endereçável e a captura, sem credencial pessoal e sem cota.
- Uma tela agora pede dois pull requests em dois repositórios, e o protótipo precisa acompanhar as regras do Ágora (#408 a #410).
- Até a #411, a #412 e a #413, o protótipo ainda não tem estados endereçáveis, capturas nem modelo de pull request. A primeira issue de design depende delas.
- Fica proibido desenhar tela nova no pen.dev e implementar a partir do Figma.
- O script de comentários do Figma (`scripts/figma-comments.mjs`) e o `.mcp.json` ficam, mas são opcionais. Apagá-los fica para uma issue de limpeza, junto com `design/`.
- Esta decisão é da esteira de desenvolvimento. Não muda nenhum serviço nem conexão do modelo em `architecture/`.

## Como é conferido

- **Paridade de tokens e componentes base:** até a #414, só os tokens, pelo `bun run check:tokens` contra `agora.lib.pen`. Depois dela, pelo check de paridade contra a revisão fixada do protótipo.
- **Forma da skill `componentes`:** conferida pelo `bun run check:skills`, mas não o conteúdo.
- **Ponteiros:** os ponteiros de `docs/DESIGN.md`, das skills e de `docs/agents/` são conferidos pelo `bun run check:docs`.
- **Só revisão:**
  - a aprovação do fundador no pull request do protótipo;
  - a issue de código bloqueada pela de design;
  - a fidelidade do código à tela aprovada, comparando a captura do app com a do protótipo;
  - o nome do componente nos dois repositórios.

## Quando rever

Quando o check de paridade falhar mais de uma vez por semana por mudança só de um lado, quando manter o protótipo alinhado às regras custar mais que a tela que ele valida, ou quando quem não roda o protótipo (cliente, pessoa nova no time) precisar ver as telas.

## Em linguagem simples

As telas novas passam a ser montadas num protótipo que funciona no navegador. O fundador abre, clica, troca quem está vendo e aprova antes de qualquer código. O pen.dev e o Figma saem do caminho. Os desenhos antigos ficam guardados, e os do épico 4 continuam valendo até a tela ser refeita. O custo é manter o protótipo fiel às regras do produto. O risco é ele divergir do aplicativo, e um check automático vai acusar a diferença nas cores e nos componentes base.
