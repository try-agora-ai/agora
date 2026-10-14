# Skills do Ágora

Catálogo das skills deste repositório. Esta pasta é a fonte única; `.claude/skills` é um link para ela.

| Skill | Quando usar | Não cobre |
| --- | --- | --- |
| `arquitetura` | Criar ou mover módulo, rota, caso de uso, repositório, tabela ou workflow; decidir onde um arquivo mora. | Como testar: veja `testes`. |
| `testes` | Antes de escrever código de produção ou teste; corrigir bug; teste instável. | Onde o código mora: veja `arquitetura`. |
| `entrevista` | O fundador traz uma ideia, um plano ou uma mudança a definir; tarefa vaga demais para virar issue. | Escrever a issue e implementar. |

As skills ensinam o como. O porquê de cada escolha de engenharia está nos ADRs (`docs/adr/`), os nomes dos conceitos do produto estão em `docs/GLOSSARY.md`, e a estrutura do sistema está em `architecture/`. Uma skill aponta para esses lugares; não copia o que está lá. O mapa completo está em `docs/README.md`.

## Para aceitar uma skill nova

- Ensina um padrão que vai se repetir, não um caso único.
- A `description` diz o assunto, quando usar e a fronteira com as vizinhas, sem resumir o passo a passo.
- Corpo com até cerca de 300 linhas, o mais importante no topo, detalhes em `references/`.
- Cada regra tem o motivo. O que o lint já impõe não é repetido.
- Não contradiz outra skill, o `AGENTS.md` nem um ADR aceito: valores e nomes são definidos num lugar só.
- Usa os termos do glossário.
- Traz as armadilhas conhecidas e um checklist verificável.
