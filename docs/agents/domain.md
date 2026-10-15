# Domínio: glossário e ADRs

Como as skills instaladas (`grill-with-docs`, `domain-modeling`, `to-spec`, `diagnosing-bugs` e as demais de `skills-lock.json`) usam o glossário e os ADRs do Ágora. **Onde estas regras diferem do que a skill sugere, valem estas.**

## Antes de explorar, leia

- **`docs/GLOSSARY.md`**: o glossário do Ágora, um contexto só para o repositório inteiro. Não há `GLOSSARY.md` na raiz nem `GLOSSARY-MAP.md`; não crie.
- **`docs/adr/`**: os ADRs que tocam a área do trabalho. O índice está em `docs/adr/README.md`.

## Glossário

- Use o termo da tabela no código, nos testes, nas issues e nos textos. Termo conflitante ou vago é contestado na hora, como a `domain-modeling` manda.
- O formato é o de `docs/GLOSSARY.md`: **uma linha na tabela** (Termo, Definição, Nome no código, Nome na interface, Sinônimos a não usar), não a lista em negrito com `_Avoid_` que a `domain-modeling` traz.
- Termo novo ou mudança de termo entra **como proposta**, no pull request que o cria, e vale com a aprovação do fundador.
- Sinônimo proibido entre crases é conferido por `bun run check:glossary`.

## ADRs

- **Toda decisão de arquitetura nova vira ADR** (`AGENTS.md`), no mesmo pull request que aplica a decisão. Isso substitui o filtro de três condições da `domain-modeling`.
- O formato é o de `docs/adr/0000-modelo.md` (Contexto, Decisão, Alternativas rejeitadas, Consequências, Como é conferido, Quando rever, Em linguagem simples), com `Status: proposta` e o próximo número do índice, não o ADR de um parágrafo da skill.
- ADR aceita vale como regra e não é editada; se o trabalho a contraria, diga e proponha mudar a tarefa ou escrever um ADR novo (`docs/adr/README.md`).
- Decisão de produto (o que a pessoa vê, pode ou paga) não é ADR: vai para a issue e é sempre perguntada ao fundador.
