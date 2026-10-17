---
name: componentes
description: 'Como um componente aprovado no pen.dev vira componente do Ágora: ler o `.pen` e o PNG do repositório, mapear variantes e tokens, nomear como na biblioteca, compor sobre o shadcn e testar. Use ao implementar ou atualizar um componente desenhado em `design/`. O fluxo de design, aprovação e sincronização com o Figma está em docs/DESIGN.md; primitives do shadcn ficam com a skill `shadcn`.'
metadata:
  revisada-em: "2026-10-15"
---

# Componentes

O componente aprovado no pen.dev é a referência, e o código segue o `.pen` do repositório (ADR-0028). O nome liga os dois: o Code Connect está suspenso no plano Pro (ADR-0023). O Figma é a documentação viva do que já está em produção; não o leia para decidir o que construir. Nomes, tokens, modo `Light`, marca e o fluxo de aprovação estão em `docs/DESIGN.md`: leia antes de começar, e é de lá que vêm os valores. A configuração do MCP da Figma, usado só na sincronização, está em `docs/LIBRARIES.md`, seção "Figma na esteira de agentes".

**Marca.** Na interface, que é em inglês, o nome é **Agora**, sem acento, inclusive no wordmark e em `aria-label`. **Ágora** só em texto em português (decisão do fundador, `docs/DESIGN.md`, "Nomes").

## Skills oficiais da Figma, pelo MCP

Só para a sincronização com o Figma (`docs/DESIGN.md`, "Feature com tela", passo 4) ou para consultar uma tela que já está em produção. As skills oficiais não estão instaladas no repositório (ADR-0022): o MCP da Figma as serve como recurso, na versão do servidor. Leia o recurso inteiro antes da primeira ferramenta que ele cobre; se o cliente já tem o plugin da Figma com a mesma skill, use a do plugin.

| Antes de | Carregue |
| --- | --- |
| `get_design_context` | `skill://figma/figma-design-to-code/SKILL.md` |
| `use_figma` (qualquer script no arquivo, inclusive só leitura) | `skill://figma/figma-use/SKILL.md` |

Onde uma skill oficial divergir do Ágora (escrever no Figma, criar arquivo, tokens próprios, editar `components/ui`), valem `docs/DESIGN.md`, o `AGENTS.md` e os ADRs.

## Do link ao pull request

1. **Confirme a entrada.** Leia a issue, `apps/web/AGENTS.md`, o README da pasta de design (`design/<issue>-<assunto>/`) e o ok do fundador no pull request de design. Sem o ok, ou com uma regra de produto em aberto, registre a pendência na issue e pare: o gate é o ok, não um comentário respondido.
2. **Leia o componente.** No repositório, sem MCP: a definição em `design/spike-pen/lib/<área>.mjs` (ou o nó em `agora.lib.pen`), com o nome em `metadata.component`, as variantes em `metadata.variant` e os tokens nos valores `$…`; o PNG de cada estado em `png/components/` e as telas que o usam em `png/`. Termine com a variante e o PNG de cada estado da issue.
3. **Mapeie pelo nome (ADR-0023).** O `Área / Componente` da biblioteca vira `apps/web/src/components/agora/<componente>.tsx` com o componente em PascalCase (`Conversation / Message bubble` → `message-bubble.tsx`, `MessageBubble`); cada `Propriedade=Valor` vira a prop de mesmo nome em camelCase; cada cor e medida, o token CSS, pela regra de nomes de `docs/DESIGN.md` ("Variáveis"). Procure antes um componente do Ágora que já cubra o caso. O HTML que o pen.dev exporta é referência visual, não código a colar. Token, estado ou ícone que falta no `.pen` vira pergunta na issue de design, em vez de valor solto.
4. **Teste e componha.** Carregue `testes` e `shadcn`. Um teste de comportamento, visto falhar pela asserção; depois o componente, composto sobre as primitives em `apps/web/src/components/ui`, que é código gerado e não muda à mão. Termine com cada estado, o teclado e os erros da issue cobertos.
5. **Confira a fidelidade.** Rode o app (`bun run dev`) e compare com o PNG aprovado, estado por estado, nas larguras da issue. Diferença é defeito: corrija no escopo ou relate no pull request.
6. **Entregue.** Pull request para `development` no modelo do repositório, com o caminho do `.pen` e do PNG, o nome do componente na biblioteca (`metadata.component`), a captura do app ao lado do PNG e a saída do teste vermelho e verde: o caminho, o nome e as imagens são a prova da ligação, no lugar do link e das screenshots do Figma (ADR-0028). A sincronização com o Figma vem depois da validação no staging (`docs/DESIGN.md`, "Feature com tela", passo 4).

## Armadilhas

- 2026-10-15 — `get_metadata` sozinho parece prova de leitura, mas não traz estilo nem tokens → a prova é `get_design_context` com screenshot.
- 2026-10-15 — Valor do HTML gerado pelo MCP (`#1c1917`, `16px`) copiado para o componente → vira valor solto; troque pelo token que a variável do Figma nomeia.
- 2026-10-15 — "Ágora" no texto da interface, por vir do português → é "Agora".
- 2026-10-15 — O token REST de comentários e o OAuth do MCP são credenciais diferentes → o token nunca vai para o MCP, para argumento de comando nem para log.

## Checklist

- [ ] Ok do fundador no pull request de design conferido.
- [ ] Cada estado da issue lido no `.pen` (variante e tokens) e no PNG.
- [ ] Toda cor e medida vem de token; nenhum valor solto; "Agora" na interface.
- [ ] Nada mudou em `apps/web/src/components/ui`.
- [ ] Teste visto vermelho pela asserção e depois verde; `bun run verify` passa.
- [ ] Arquivo, componente e props com os nomes da biblioteca; caminho do `.pen` e do PNG e nome do componente no pull request.
