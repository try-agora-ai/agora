---
name: componentes
description: 'Como um componente aprovado no Figma vira componente do Ágora: ler pelo MCP da Figma, mapear variantes e tokens, compor sobre o shadcn, testar e ligar pelo Code Connect. Use ao receber um link do Figma para implementar ou atualizar um componente, ou ao criar ou mudar um mapeamento do Code Connect. O fluxo de design e aprovação de telas está em docs/DESIGN.md; primitives do shadcn ficam com a skill `shadcn`.'
metadata:
  revisada-em: "2026-10-15"
---

# Componentes

O componente aprovado no Figma é a referência, e o código segue o Figma (ADR-0022). Arquivo, páginas, nomes, tokens, modo `Light`, marca e o fluxo de aprovação estão em `docs/DESIGN.md`: leia antes de começar, e é de lá que vêm os valores. A configuração do MCP está em `docs/LIBRARIES.md`, seção "Figma na esteira de agentes".

**Marca.** Na interface, que é em inglês, o nome é **Agora**, sem acento, inclusive no wordmark e em `aria-label`. **Ágora** só em texto em português (decisão do fundador, `docs/DESIGN.md`, "Nomes").

## Skills oficiais da Figma, pelo MCP

As skills oficiais não estão instaladas no repositório (ADR-0022): o MCP da Figma as serve como recurso, na versão do servidor. Leia o recurso inteiro antes da primeira ferramenta que ele cobre; se o cliente já tem o plugin da Figma com a mesma skill, use a do plugin.

| Antes de | Carregue |
| --- | --- |
| `get_design_context` | `skill://figma/figma-design-to-code/SKILL.md` |
| `use_figma` (qualquer script no arquivo, inclusive só leitura) | `skill://figma/figma-use/SKILL.md` |
| Criar ou mudar um mapeamento do Code Connect | `skill://figma/figma-code-connect/SKILL.md` |

Onde uma skill oficial divergir do Ágora (escrever no Figma, criar arquivo, tokens próprios, editar `components/ui`), valem `docs/DESIGN.md`, o `AGENTS.md` e os ADRs.

## Do link ao pull request

1. **Confirme a entrada.** Leia a issue, `apps/web/AGENTS.md` e o ok do fundador na issue de design que a bloqueava. Extraia `fileKey` e `nodeId` do link (`node-id=356-12357` vira `356:12357`). Sem o ok, ou com uma regra de produto em aberto, registre a pendência na issue e pare: o gate é o ok, não um comentário respondido.
2. **Leia o componente.** `get_design_context` com screenshot, para o conjunto e para cada variante pedida. Resposta grande demais: `get_metadata` e depois os nodes filhos. Termine com contexto e screenshot de cada estado da issue.
3. **Mapeie.** Para cada propriedade do Figma, a prop do React; para cada cor e medida, o token CSS, pela regra de nomes de `docs/DESIGN.md` ("Variáveis"). Procure antes um componente do Ágora ou um mapeamento do Code Connect que já cubra o caso (`get_code_connect_map`). O HTML que o MCP devolve é referência visual, não código a colar. Token, estado ou ícone que falta no Figma vira pergunta na issue de design, em vez de valor solto.
4. **Teste e componha.** Carregue `testes` e `shadcn`. Um teste de comportamento, visto falhar pela asserção; depois o componente, composto sobre as primitives em `apps/web/src/components/ui`, que é código gerado e não muda à mão. Termine com cada estado, o teclado e os erros da issue cobertos.
5. **Confira a fidelidade.** Rode o app (`bun run dev`) e compare com a screenshot aprovada, estado por estado, nas larguras da issue. Diferença é defeito: corrija no escopo ou relate no pull request.
6. **Ligue pelo Code Connect.** Siga `figma-code-connect`. Confira antes que o componente está publicado em `30 / Components` e que o plano do time permite Code Connect. Cubra todas as variantes e confirme a ligação lendo o node de novo pelo MCP. Se plano, publicação ou uma dependência nova bloquear, escreva o bloqueio e a decisão pedida no pull request: sem leitura de confirmação, o vínculo não existe. Dependência nova pede a pergunta do `AGENTS.md`.
7. **Entregue.** Pull request para `development` no modelo do repositório, com o link do node, as screenshots (Figma e app), a saída do teste vermelho e verde e o Code Connect ou o bloqueio. Comentários do fundador no Figma: script e recorte de `docs/DESIGN.md`, "Ler e responder comentários".

## Armadilhas

- 2026-10-15 — `get_metadata` sozinho parece prova de leitura, mas não traz estilo nem tokens → a prova é `get_design_context` com screenshot.
- 2026-10-15 — Valor do HTML gerado pelo MCP (`#1c1917`, `16px`) copiado para o componente → vira valor solto; troque pelo token que a variável do Figma nomeia.
- 2026-10-15 — "Ágora" no texto da interface, por vir do português → é "Agora".
- 2026-10-15 — O token REST de comentários e o OAuth do MCP são credenciais diferentes → o token nunca vai para o MCP, para argumento de comando nem para log.

## Checklist

- [ ] Ok do fundador na issue de design conferido.
- [ ] Skill oficial lida pelo MCP antes de cada ferramenta da tabela.
- [ ] Cada estado da issue lido com `get_design_context` e screenshot.
- [ ] Toda cor e medida vem de token; nenhum valor solto; "Agora" na interface.
- [ ] Nada mudou em `apps/web/src/components/ui`.
- [ ] Teste visto vermelho pela asserção e depois verde; `bun run verify` passa.
- [ ] Code Connect confirmado por leitura, ou bloqueio escrito no pull request.
