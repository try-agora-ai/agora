---
name: componentes
description: 'Como uma tela ou um componente aprovado no protótipo (`agora-design-system`) vira componente do Ágora: ler o componente, o estado endereçável e a captura aprovados, mapear props e tokens, nomear igual ao protótipo, compor sobre o shadcn e testar. Use ao implementar ou atualizar um componente de tela no `apps/web`, inclusive os do épico 4 desenhados em `design/`. O fluxo de design e de aprovação está em docs/DESIGN.md; primitives do shadcn ficam com a skill `shadcn`.'
metadata:
  revisada-em: "2026-10-25"
---

# Componentes

A tela aprovada no protótipo é a referência, e o código segue a revisão do `agora-design-system` em que ela entrou (ADR-0065). O nome liga os dois: o componente tem o mesmo nome no protótipo e na web. O protótipo empresta forma, não regra: onde ele contradiz um épico, um ADR ou o glossário, valem esses. Nomes, tokens, modo `Light`, marca e o fluxo de aprovação estão em `docs/DESIGN.md`: leia antes de começar, e é de lá que vêm os valores.

**Marca.** Na interface, que é em inglês, o nome é **Agora**, sem acento, inclusive no wordmark e em `aria-label`. **Ágora** só em texto em português (decisão do fundador, `docs/DESIGN.md`, "Nomes").

## Da tela aprovada ao pull request

1. **Confirme a entrada.** Leia a issue, `apps/web/AGENTS.md` e o pull request da issue de design no `agora-design-system`: a aprovação do fundador, o merge, os endereços dos estados, as capturas e o roteiro "Como navegar". Sem o merge, ou com uma regra de produto em aberto, registre a pendência na issue e pare: o gate é o merge da tela aprovada, não um comentário respondido. Termine com o commit da `main` do protótipo em que a tela entrou.
2. **Leia o componente.** No protótipo, nesse commit: o componente em `src/components/agora/`, as props que cada estado usa e os tokens nas classes; rode o protótipo e abra o endereço de cada estado, seguindo o roteiro com o cenário de cada passo. Termine com as props e a captura de cada estado da issue.
3. **Mapeie pelo nome.** O componente da web tem o nome React do protótipo e mora em `apps/web/src/components/agora/<componente>.tsx` (`MessageBubble` → `message-bubble.tsx`). Cada variante é a prop de mesmo nome, em camelCase; cada cor e medida, o token CSS de `docs/DESIGN.md` ("Variáveis"). Procure antes um componente do Ágora que já cubra o caso. O código do protótipo é referência de forma, não código a colar: ele tem dados fixos e regras simuladas. Token, estado ou ícone que falta no protótipo vira pergunta na issue de design, em vez de valor solto.
4. **Teste e componha.** Carregue `testes` e `shadcn`. Um teste de comportamento, visto falhar pela asserção; depois o componente, composto sobre as primitives em `apps/web/src/components/ui`, que é código gerado e não muda à mão. Termine com cada estado, o teclado e os erros da issue cobertos.
5. **Confira a fidelidade.** Rode o app (`bun run dev`) e compare com a captura aprovada, estado por estado, nas larguras da issue. Diferença é defeito: corrija no escopo ou relate no pull request. Diferença que vem de uma regra do Ágora contrariada pelo protótipo segue a regra e é relatada, com a correção aberta no protótipo.
6. **Entregue.** Pull request para `development` no modelo do repositório, com o pull request do protótipo e o commit, o endereço de cada estado, o nome do componente, a captura do app ao lado da captura aprovada e a saída do teste vermelho e verde: o nome, os endereços e as imagens são a prova da ligação.

**Tela do épico 4 aprovada em `design/`** (#379, #380, #381). Ela não volta ao protótipo: nos passos 1 e 2, a entrada é o README da pasta `design/<issue>-<assunto>/`, a definição em `design/spike-pen/lib/<área>.mjs` (nome em `metadata.component`, variantes em `metadata.variant`, tokens nos valores `$…`) e o PNG de cada estado em `png/`. O `Área / Componente` vira o nome React (`Conversation / Message bubble` → `MessageBubble`), e `Propriedade=Valor`, a prop. O pull request leva o caminho do `.pen` e do PNG no lugar do pull request do protótipo.

## Armadilhas

- 2026-10-15 — Valor solto (`#1c1917`, `16px`) copiado de um código de referência para o componente → troque pelo token que o valor nomeia.
- 2026-10-15 — "Ágora" no texto da interface, por vir do português → é "Agora".
- 2026-10-25 — Botão ou ação que o protótipo mostra a todos, mas que a regra do Ágora dá só a um papel (revisão das jornadas, #83) → o protótipo empresta forma, não regra: confira o cenário no roteiro e a função `canX` do módulo `policy`.

## Checklist

- [ ] Merge do pull request da tela no protótipo conferido, com o commit anotado.
- [ ] Cada estado da issue aberto no endereço dele e comparado com a captura aprovada.
- [ ] Toda cor e medida vem de token; nenhum valor solto; "Agora" na interface.
- [ ] Nada mudou em `apps/web/src/components/ui`.
- [ ] Teste visto vermelho pela asserção e depois verde; `bun run verify` passa.
- [ ] Componente e props com o nome do protótipo; pull request do protótipo, endereços e capturas no pull request.
