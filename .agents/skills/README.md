# Skills do Ágora

Catálogo das skills deste repositório. Esta pasta é a fonte única; `.claude/skills` é um link para ela.

| Skill | Quando usar | Não cobre |
| --- | --- | --- |
| `arquitetura` | Criar ou mover módulo, rota, caso de uso, repositório, tabela ou workflow; decidir onde um arquivo mora. | Como testar: veja `testes`. |
| `testes` | Antes de escrever código de produção ou teste; corrigir bug; teste instável. | Onde o código mora: veja `arquitetura`. |
| `componentes` | Implementar ou atualizar componente de tela no app, com as referências visuais e o fluxo vigente de `docs/DESIGN.md` (ADR-0079). | Pesquisa e fluxo de tela: `docs/DESIGN.md`. Primitives: `shadcn`. |
| `manutencao-docs` | Organizar docs e READMEs, consolidar instruções vencidas ou duplicadas, decidir onde documentar e avaliar arquivo documental sem uso. | Reorganização de código e limpeza de arquivos não versionados. |

## Skills instaladas

Vêm de [mattpocock/skills](https://github.com/mattpocock/skills) e dos fornecedores das bibliotecas; a licença vem na pasta da skill ou, quando não vem, está em [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) (as de Matt Pocock e a `qdrant-advisor`), com a versão travada em `skills-lock.json`. Não são editadas à mão e seguem sempre o fornecedor: o workflow "Skills update", quando disparado manualmente, roda `npx skills update` e abre um pull request com o que mudou. A operação atual dos workflows está em [`docs/DEVELOPMENT.md`](../../docs/DEVELOPMENT.md#github-actions). Ficam em inglês, como vêm, com os comandos que executam ao carregar (o fundador aceitou o da `shadcn`, `npx shadcn@latest info --json`, em 2026-10-14). O que elas precisam saber do Ágora está em `docs/agents/`, e vale por cima do que sugerem. `bun run check:skills` confere todas contra caracteres invisíveis e byte NUL.

| Skill | Quando usar |
| --- | --- |
| `grill-with-docs` | O fundador traz algo a definir: entrevista em rodadas, com a resposta recomendada, gravando glossário e ADR. Usa `grilling` e `domain-modeling`. |
| `grilling` | Entrevista em rodadas que põe à prova um plano ou uma decisão, sem gravar nada; a `grill-with-docs` a usa. |
| `domain-modeling` | Ao discutir um termo do produto, editar `docs/GLOSSARY.md` ou registrar um ADR; a `grill-with-docs` a usa. As regras de `docs/agents/domain.md` valem por cima dela. |
| `to-spec` | Depois da entrevista de um épico: escreve a spec no corpo do épico, sem nova entrevista. |
| `to-tickets` | Quebra o épico em issues verticais, com sub-issues e bloqueios; publica só depois do "sim" do fundador. |
| `wayfinder` | Épico nebuloso demais para uma entrevista: issue-mapa com perguntas resolvidas uma por sessão. |
| `prototype` | Dúvida de tela ou de lógica que a conversa não resolve: protótipo descartável. |
| `research` | Pesquisa em fontes primárias, com citações. |
| `diagnosing-bugs` | Bug com causa obscura: reproduzir, minimizar, hipóteses, depois corrigir. Completa a `testes`. |
| `retro` | Depois de um trabalho difícil, ou sobre o "Retorno sobre as instruções" dos pull requests: vira check, regra ou ponteiro. |
| `writing-for-agents` | Ao escrever ou revisar uma skill, o `AGENTS.md` ou um documento lido por agentes. |
| `temporal-developer` | Ao escrever ou testar workflow e activity do Temporal (`apps/run-worker`). Onde diverge, vale a `arquitetura`. |
| `shadcn` | Ao criar ou mudar componente de tela com shadcn/ui (`apps/web`). |
| `likec4-dsl` | Ao mudar o modelo de arquitetura em `architecture/`. |
| `qdrant-advisor` | Ao revisar ou mudar o uso do Qdrant no Core (`rust/crates/core`: collections, filtro, indexação, busca) e ao investigar busca lenta, memória ou resultado ruim do Qdrant. Busca ao vivo as skills oficiais em `skills.qdrant.tech`, sem instalar nada. Onde diverge, valem o ADR-0042 (filtro obrigatório dentro do Qdrant) e a `arquitetura`. |
| `better-auth-best-practices` | Ao mexer no adaptador do login (`packages/domain/src/adapters/better-auth/`). Onde mandar `npx auth@latest` ou `drizzle-kit push`, vale o ADR-0003: schema em Drizzle e migration gerada por `bun run db:generate`. |
| `better-auth-security-best-practices` | Ao mudar cookie, sessão, origens confiáveis ou rate limit do login. |
| `organization-best-practices` | Ao mexer em workspace, `workspace_member`, papéis ou convites (plugin organization, ADR-0020). |

As skills ensinam o como. O porquê de cada escolha de engenharia está nos ADRs (`docs/adr/`), os nomes dos conceitos do produto estão em `docs/GLOSSARY.md`, e a estrutura do sistema está em `architecture/`. Uma skill aponta para esses lugares; não copia o que está lá. O mapa completo está em `docs/README.md`.

## Para aceitar uma skill nova

O critério de escrita é o da skill `writing-for-agents`: ela vale para a skill e para todo documento que um agente lê. Além dele:

- Ensina um padrão que vai se repetir, não um caso único.
- A `description` diz o assunto, quando usar e a fronteira com as vizinhas, sem resumir o passo a passo.
- Corpo com até cerca de 300 linhas, o mais importante no topo, detalhes em `references/`.
- Cada regra tem o motivo. O que o lint já impõe não é repetido.
- Não contradiz outra skill, o `AGENTS.md` nem um ADR aceito: valores e nomes são definidos num lugar só.
- Usa os termos do glossário.
- Traz as armadilhas conhecidas e um checklist verificável. Cada armadilha nova cita a issue ou o pull request de origem. A armadilha que passa a ser coberta por um check sai da skill no pull request que cria o check.
