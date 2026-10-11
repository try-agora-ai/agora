# Mapa da documentação

Cada fato mora num lugar só. Esta página diz onde, para quem, como se mantém em dia e o que uma máquina confere. Ela não repete o conteúdo dos documentos.

| O quê | Onde mora | Quem lê | Como se mantém vivo | Conferido automaticamente |
| --- | --- | --- | --- | --- |
| Instruções sempre válidas para agentes | [`AGENTS.md`](../AGENTS.md) | agente | Mudança em pull request próprio; até 100 linhas | Não |
| Padrões de desenvolvimento, sob demanda | [`.agents/skills/`](../.agents/skills/README.md) | agente | Campo `revisada-em`; o retorno de cada issue vira pull request próprio | Não |
| Como rodar, testar e configurar | [`README.md`](../README.md) e o `README.md` de cada pasta | os dois | Atualizado no pull request que muda o comando ou a pasta | Não |
| Decisões de arquitetura (ADR) | [`docs/adr/`](adr/README.md) | os dois | Decisão nova vira ADR no mesmo pull request; ADR aceita não é editada, é substituída | Não; cada ADR diz, em "Como é conferido", o que impõe a decisão |
| Padrões de código e o check de cada um | [ADR-0015](adr/0015-padroes-de-codigo-e-verificacoes.md) | os dois | Regra nova entra com o check e com a linha na tabela "Como é conferido" | `pnpm verify` e o workflow "Formato do pull request" |
| Roteiro do revisor independente | [`docs/REVIEW.md`](REVIEW.md) | agente revisor | Muda quando um defeito escapa da revisão ou quando um item passa a ser conferido por máquina | Não |
| Termos do produto | [`docs/GLOSSARY.md`](GLOSSARY.md) | os dois | Aprovado pelo fundador; termo novo entra como proposta no pull request que o cria e vale com a aprovação dele | `pnpm check:glossary`, no `pnpm verify` e no CI: falha se achar sinônimo proibido |
| Estrutura do sistema (LikeC4) | [`architecture/`](../architecture/README.md) | os dois | Muda no pull request que muda a arquitetura; marca `#entregue` no pull request que entrega a peça | `pnpm arch:validate`, no CI (sintaxe e referências) |
| Sessão do Claude Code na nuvem | [`docs/cloud.md`](cloud.md) e `scripts/cloud/` | os dois | Atualizado no pull request que muda os scripts ou o hook da sessão | Não |
| Formatos de requisição, resposta e erro | `packages/contracts` | os dois | É código: o schema é a referência | `pnpm typecheck` e os testes |
| Schema do banco | `packages/domain` (`*.schema.ts` e `migrations/`) | agente | É código: o SQL revisado é a referência | Testes de integração criam o banco pelas migrations; `schema.unit.test.ts` confere nomes, colunas obrigatórias e `timestamptz` |
| Trabalho a fazer e feito | Issues, épicos e Milestones do GitHub | os dois | A issue é a fonte da verdade; fecha quando o pull request entra | Não |
| Registro do trabalho de cada entrega | Descrição do pull request, no modelo de [`.github/pull_request_template.md`](../.github/pull_request_template.md) | pessoa (o fundador) | Escrita pelo autor; a seção de revisão, pelo revisor | Workflow "Formato do pull request" |
| Decisões de produto, pesquisas e roteiro | Fora deste repositório, no espaço de planejamento | pessoa e agente de planejamento | A issue copia a regra de que precisa | Não |

## Formato do pull request

O workflow `.github/workflows/pr-format.yml` roda `scripts/check-pr-body.mjs` quando um pull request é aberto, atualizado ou tem a descrição editada. Ele lê a descrição do evento do GitHub e falha se:

- faltar alguma seção do modelo, ou se elas estiverem fora de ordem;
- alguma seção estiver vazia, isto é, só com o título ou só com o comentário do modelo. Onde o modelo aceita "Nada" ou "nenhuma", a palavra precisa estar escrita. A exceção é "Revisão independente", que o revisor preenche depois;
- a tabela de "Critérios de aceite" não tiver ao menos uma linha;
- alguma linha da tabela estiver com a coluna "Estado" vazia;
- alguma linha da tabela estiver com a coluna "Prova" vazia ou só com "N/A", "ok", "-" ou "—";
- faltar a linha `Closes #N` (a pontuação no fim, como em `Closes #12.`, é aceita).

O check confere a forma, não o conteúdo: não valida o texto da coluna "Estado", nem se a issue citada existe.

O mesmo workflow roda mais três checks, que comparam o pull request com a base (ADR-0015):

- **Testes protegidos** (`scripts/check-test-protection.mjs`): falha se um arquivo de teste foi apagado ou se, em algum arquivo de teste, caiu o número de casos (`it`, `test`) ou de asserções (`expect`, `assert`). Passa se a descrição tiver a linha `Testes alterados: <motivo>`.
- **Dependência nova** (`scripts/check-new-deps.mjs`): falha se algum `package.json` ganhou uma dependência que não tem a linha `Dependência nova: <pacote> — <motivo>` na descrição. Mudança de versão e pacote do próprio repositório (`workspace:`) não contam.
- **Commits e título** (`scripts/check-commits.mjs`): falha se o assunto de um commit do pull request, ou o título dele, não for `<tipo>: <assunto>` com tipo convencional, sem ponto final e no imperativo. Commits de merge e os anteriores a 2026-10-11 não são conferidos. O idioma não é conferido por máquina.

Exceções, para o check não travar o próprio repositório:

- **Sem issue associada.** No lugar de `Closes #N`, escreva `Sem issue associada: <motivo>`. Os critérios de aceite passam a ser os do pedido que originou o trabalho.
- **Automação.** Pull request aberto por conta de automação (dependabot, renovate ou qualquer conta marcada pelo GitHub como automação) é dispensado.

Para conferir antes de abrir: salve a descrição num arquivo e rode `pnpm check:pr <arquivo>`, que roda os quatro checks contra a `origin/main`.

O GitHub não bloqueia o merge quando um check falha (plano gratuito). Vale a regra do `AGENTS.md`: só se faz merge com a verificação verde.
