# ADR-0023: O Code Connect fica suspenso no plano Pro, e o nome liga o componente do Figma ao do código

Status: aceita; a prova da ligação no pull request de cada componente passa a ser o `.pen`, o PNG e o nome do componente na biblioteca do pen.dev, no lugar do link do node e das screenshots do Figma (ADR-0028)
Data: 2026-10-15
Origem: #124 — decisão do fundador registrada na issue em 2026-10-15
Substitui: ADR-0022, só o item de Code Connect (o resto do ADR-0022 continua valendo)

## Contexto

O ADR-0022 liga cada componente do Figma ao do código pelo Code Connect. No PR #120, a Figma recusou: `Code connections can only be made in libraries that are in Organization or Enterprise plans.` O time está no plano Pro, e o fundador decidiu não subir de plano agora.

A recusa diverge da documentação. A [página do Code Connect](https://developers.figma.com/docs/code-connect/), consultada em 2026-10-15, diz "Available on a Dev or Full seat on the Professional, Organization, and Enterprise plans" e "Professional plans can have one active library and one active framework". Não sabemos a causa da recusa. A hipótese mais provável é que a biblioteca do arquivo não estava publicada, e a mensagem genérica da Figma fala só de plano; outra hipótese é um limite do Professional que a documentação não descreve. A suspensão não depende de resolver isso: é decisão do fundador.

No Professional, com assento Full, o MCP da Figma aceita "Up to 200 per day, 10 per minute" chamadas de ferramenta, compartilhadas entre os agentes; algumas ferramentas são isentas, como `add_code_connect_map`, `create_new_file`, `generate_figma_design` e `whoami` ([Rate limits and access](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/), consultada em 2026-10-15).

## Decisão

- O Code Connect não é usado enquanto o time estiver no plano Pro. Nenhum documento, skill ou issue o exige como passo ou critério de aceite.
- A ligação Figma → código é feita pelo nome: o componente `Área / Componente` de `30 / Components` (`docs/DESIGN.md`, "Nomes") vira `apps/web/src/components/agora/<componente>.tsx`, com o componente React em PascalCase (`Conversation / Message bubble` → `message-bubble.tsx`, `MessageBubble`), e cada propriedade de variante `Propriedade=Valor` vira uma prop com o mesmo nome em camelCase. A skill `componentes` descreve o fluxo.
- O pull request de cada componente traz o link do node do Figma e as screenshots do Figma e do app; é essa a prova da ligação.
- O Code Connect volta quando funcionar no plano do time (veja "Quando rever"), por um ADR novo que reative o item do ADR-0022, e os componentes já implementados ganham o mapeamento numa issue própria.

## Alternativas rejeitadas

- **Subir para o plano Organization agora:** custo que o fundador decidiu não assumir nesta fase (fora do escopo da #124).
- **Manter o Code Connect como passo, com o bloqueio escrito em cada pull request:** repete a mesma pendência em todo componente e deixa critérios de aceite que nenhum pull request consegue cumprir.
- **Mapear num arquivo nosso (tabela de node para componente):** mais um índice mantido à mão, que envelhece; o nome já é regra em `docs/DESIGN.md` e é conferido na revisão.
- **Editar o ADR-0022:** ADR aceita não é editada (`docs/adr/README.md`).

## Consequências

Os componentes saem sem o trecho de código no Dev Mode do Figma; quem olha o Figma acha o componente do código pelo nome. Renomear um componente no Figma pede renomear no código no mesmo pull request. A cota do MCP passa a ser restrição do fluxo: os agentes juntam o trabalho em menos chamadas (`docs/DESIGN.md`, "Cota do MCP"). Quando o Code Connect voltar, há um passo de migração para os componentes já feitos.

## Como é conferido

Só revisão: o revisor confere nome do arquivo, do componente e das props contra o node do Figma no pull request. `bun run check:skills` confere a forma da skill `componentes`, não o conteúdo. Não há check automático da cota.

## Quando rever

Quando o time passar para o plano Organization ou Enterprise; quando alguém publicar o arquivo como biblioteca do time e o teste de um mapeamento pelo Code Connect passar no Pro (é o primeiro teste a fazer, antes de qualquer mudança de plano); ou quando a cota do MCP travar o trabalho dos agentes mais de uma vez na mesma semana.

## Em linguagem simples

O vínculo automático entre o desenho no Figma e o código foi recusado no nosso plano da Figma, embora a documentação diga que ele funciona com limites; decidimos não pagar um plano mais caro agora e testar de novo publicando a biblioteca. Enquanto isso, cada componente do aplicativo tem o mesmo nome do componente no Figma, e o pull request mostra o desenho ao lado do resultado. O custo é ter de procurar pelo nome em vez de clicar no vínculo; o risco é um nome divergir, o que a revisão pega. Os agentes também têm um limite diário de leituras do Figma e precisam economizá-las.
