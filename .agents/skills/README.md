# Skills do Ágora

Catálogo das skills deste repositório. Esta pasta é a fonte única; `.claude/skills` é um link para ela.

| Skill | Quando usar | Não cobre |
| --- | --- | --- |
| `arquitetura` | Criar ou mover módulo, rota, caso de uso, repositório, tabela ou workflow; decidir onde um arquivo mora. | Como testar: veja `testes`. |
| `testes` | Antes de escrever código de produção ou teste; corrigir bug; teste instável. | Onde o código mora: veja `arquitetura`. |

## Skills instaladas

Vêm de [mattpocock/skills](https://github.com/mattpocock/skills) (licença em [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)), com a versão travada em `skills-lock.json`. Não são editadas à mão: mudam só por `npx skills update`, num pull request próprio que diz o que mudou. Ficam em inglês, como vêm. O que elas precisam saber do Ágora está em `docs/agents/`, e vale por cima do que sugerem.

| Skill | Quando usar |
| --- | --- |
| `grill-with-docs` | O fundador traz algo a definir: entrevista em rodadas, com a resposta recomendada, gravando glossário e ADR. Usa `grilling` e `domain-modeling`. |
| `to-spec` | Depois da entrevista de um épico: escreve a spec no corpo do épico, sem nova entrevista. |
| `to-tickets` | Quebra o épico em issues verticais, com sub-issues e bloqueios; publica só depois do "sim" do fundador. |
| `wayfinder` | Épico nebuloso demais para uma entrevista: issue-mapa com perguntas resolvidas uma por sessão. |
| `prototype` | Dúvida de tela ou de lógica que a conversa não resolve: protótipo descartável. |
| `research` | Pesquisa em fontes primárias, com citações. |
| `diagnosing-bugs` | Bug com causa obscura: reproduzir, minimizar, hipóteses, depois corrigir. Completa a `testes`. |
| `retro` | Depois de um trabalho difícil, ou sobre o "Retorno sobre as instruções" dos pull requests: vira check, regra ou ponteiro. |
| `writing-for-agents` | Ao escrever ou revisar uma skill, o `AGENTS.md` ou um documento lido por agentes. |
| `setup-matt-pocock-skills` | Só para refazer a configuração de `docs/agents/`. |

As skills ensinam o como. O porquê de cada escolha de engenharia está nos ADRs (`docs/adr/`), os nomes dos conceitos do produto estão em `docs/GLOSSARY.md`, e a estrutura do sistema está em `architecture/`. Uma skill aponta para esses lugares; não copia o que está lá. O mapa completo está em `docs/README.md`.

## Para aceitar uma skill nova

- Ensina um padrão que vai se repetir, não um caso único.
- A `description` diz o assunto, quando usar e a fronteira com as vizinhas, sem resumir o passo a passo.
- Corpo com até cerca de 300 linhas, o mais importante no topo, detalhes em `references/`.
- Cada regra tem o motivo. O que o lint já impõe não é repetido.
- Não contradiz outra skill, o `AGENTS.md` nem um ADR aceito: valores e nomes são definidos num lugar só.
- Usa os termos do glossário.
- Traz as armadilhas conhecidas e um checklist verificável.
