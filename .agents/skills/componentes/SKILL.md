---
name: componentes
description: 'Implementar ou atualizar componente de tela no apps/web: identificar a referência visual, mapear estados, props e tokens, compor sobre shadcn e testar. Na v1 interna a tela vai direto ao app (ADR-0079); referências existentes do protótipo e de design/ continuam úteis. Leia docs/DESIGN.md para o fluxo vigente e as regras de forma; primitives ficam com shadcn.'
metadata:
  revisada-em: "2026-11-05"
---

# Componentes

Na v1 interna, a tela vai direto ao app, com a Dust e o protótipo existente como referência, sem aprovação prévia no protótipo (ADR-0079). Leia `docs/DESIGN.md` antes de começar: lá estão o fluxo vigente, nomes, tokens, modo `Light` e marca. A referência empresta forma; onde contradiz um épico, um ADR ou o glossário, valem esses.

**Marca.** Na interface, que é em inglês, o nome é **Agora**, sem acento, inclusive no wordmark e em `aria-label`. **Ágora** só em texto em português (decisão do fundador, `docs/DESIGN.md`, "Nomes").

## Da referência ao pull request

1. **Confirme a entrada.** Leia a issue, `apps/web/AGENTS.md` e o fluxo vigente em `docs/DESIGN.md`. Identifique a referência de UX da Dust por jornada e as telas existentes do protótipo, quando houver. Registre a referência e os estados da issue. Regra de produto em aberto volta à issue; ausência de merge no protótipo não bloqueia a implementação na v1 interna.
2. **Leia a referência.** Quando houver componente no protótipo, fixe sua revisão e leia `src/components/agora/`, props, tokens e estados endereçáveis; abra os estados disponíveis e suas capturas. Para referência visual externa, carregue a skill de pesquisa visual aplicável. Termine com os estados, cenários e referências identificados, distinguindo o que existe do que será construído no app.
3. **Mapeie pelo nome.** Procure antes um componente do Ágora que cubra o caso. Havendo equivalente no protótipo, preserve seu nome React e o das props; na web, use `apps/web/src/components/agora/<componente>.tsx` (`MessageBubble` → `message-bubble.tsx`). Use os tokens de `docs/DESIGN.md` ("Variáveis"). O código de referência tem dados fixos e regras simuladas: reescreva a forma com as regras do Ágora. Token, estado ou ícone ausente é resolvido na issue do app, seguindo DESIGN; decisão de produto pede resposta do fundador.
4. **Teste e componha.** Carregue `testes` e `shadcn`. Um teste de comportamento, visto falhar pela asserção; depois o componente, composto sobre as primitives em `apps/web/src/components/ui`, que é código gerado e não muda à mão. Termine com cada estado, o teclado e os erros da issue cobertos.
5. **Confira no app.** Rode o app e confira estado por estado, nas larguras da issue, comparando com as referências identificadas. Corrija diferenças no escopo ou relate o limite no pull request. Acessibilidade, permissões e regras do Ágora orientam a comparação; uma simulação do protótipo não as substitui.
6. **Entregue.** Use o modelo de pull request para `development`, com a referência seguida, a revisão quando houver, estados/cenários, nomes dos componentes, capturas reais do app e a saída do teste vermelho e verde. O fundador avalia no staging e o ajuste vira a próxima issue, conforme DESIGN.

**Tela do épico 4 aprovada em `design/`** (#379, #380, #381). A referência é o README de `design/<issue>-<assunto>/`, a definição em `design/spike-pen/lib/<área>.mjs` (nome em `metadata.component`, variantes em `metadata.variant`, tokens nos valores `$…`) e o PNG de cada estado em `png/`. `Área / Componente` vira o nome React (`Conversation / Message bubble` → `MessageBubble`), e `Propriedade=Valor`, a prop. Registre os caminhos do `.pen` e do PNG como referência, até a tela ser reorganizada.

## Armadilhas

- 2026-10-15 — Valor solto (`#1c1917`, `16px`) copiado de um código de referência para o componente → troque pelo token que o valor nomeia.
- 2026-10-15 — "Ágora" no texto da interface, por vir do português → é "Agora".
- 2026-10-25 — Botão ou ação que o protótipo mostra a todos, mas que a regra do Ágora dá só a um papel (revisão das jornadas, #83) → o protótipo empresta forma, não regra: confira o cenário no roteiro e a função `canX` do módulo `policy`.

## Checklist

- [ ] Referência visual e revisão, quando houver, registradas; fluxo vigente de DESIGN conferido.
- [ ] Cada estado da issue conferido no app, com captura real e cenário identificado.
- [ ] Toda cor e medida vem de token; nenhum valor solto; "Agora" na interface.
- [ ] Acessibilidade, teclado, erros e permissões da issue conferidos.
- [ ] Nada mudou em `apps/web/src/components/ui`.
- [ ] Teste visto vermelho pela asserção e depois verde; validação do diff conforme `docs/DEVELOPMENT.md`.
- [ ] Componente e props preservam os nomes da referência existente; referências, estados e capturas no pull request.
