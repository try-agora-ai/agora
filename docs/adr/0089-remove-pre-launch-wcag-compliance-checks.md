# ADR-0089: As verificações de conformidade WCAG saem antes do lançamento

Status: aceita
Data: 2026-11-04
Origem: #835 (decisão explícita do fundador)

## Contexto

A rodada noturna falha por contraste medido pelo axe. O fundador decidiu preservar o visual atual e retirar as verificações de conformidade antes do lançamento: "quero tirar essas regras de wcag ai vamos manter do jeito que ta tamo com muita regra pra quem ainda nem lançou". Este ADR complementa os limites dos checks do ADR-0015.

## Decisão

- Saem as análises de axe e as asserções de ratios de contraste dos testes e roteiros de auditoria, assim como a dependência `@axe-core/playwright` e sua entrada no catálogo.
- Ficam o visual atual e os testes de produto: superfície warm, foco visível, reflow a 320 px, drawer, título da página e comportamento por teclado.
- Ficam as regras a11y do preset `recommended` do Biome. Alterá-las exige outra decisão do fundador.
- A #480, que propunha axe nas jornadas, fica obsoleta por esta decisão.

## Alternativas rejeitadas

- **Mudar as cores para satisfazer o axe:** o fundador decidiu manter o visual atual.
- **Manter auditorias WCAG como portão antes do lançamento:** contraria a retirada explícita decidida pelo fundador.

## Consequências

Os checks não certificam conformidade WCAG nem impõem ratios de contraste. Continuam as verificações estáticas de acessibilidade do Biome e os testes de produto, sem equivaler a uma auditoria de conformidade.

## Como é conferido

`bun run lint` mantém as regras a11y do Biome. `bun run verify:changed` confere os testes afetados de menções, superfícies, editores, foco e reflow. A revisão confere a ausência de axe e ratios e que nenhum arquivo de produção da web mudou; a justificativa `Testes alterados:` registra a autorização em `bun run check:pr`.

## Quando rever

Quando o fundador decidir retomar uma auditoria de conformidade WCAG para o lançamento ou para um requisito de cliente.

## Em linguagem simples

Retiramos os testes que exigiam conformidade formal de acessibilidade antes do lançamento. A aparência e o funcionamento atuais continuam protegidos pelos testes de produto, e as regras de acessibilidade do código permanecem. O custo é deixar de detectar automaticamente violações WCAG, inclusive contraste insuficiente.
