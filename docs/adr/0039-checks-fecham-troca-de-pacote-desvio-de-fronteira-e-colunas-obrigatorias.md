# ADR-0039: Os checks barram a troca de pacote pelo catálogo e por `overrides`, o módulo que sai de `modules/` por outro caminho e a coluna obrigatória com tipo ou nulidade errados

Status: proposta
Data: 2026-10-17
Origem: #42

## Contexto

O ADR-0015 lista, em "O que os checks não barram", o que só o revisor confere. A revisão do #41 reproduziu ali brechas que um check consegue fechar com poucas linhas: um pacote trocado sem nenhum nome de dependência mudar, um módulo do domínio que chega ao interno de outro por um arquivo de fora de `modules/`, e colunas obrigatórias conferidas só pelo nome. O ADR-0015 está aceito e não é editado; este registra o que muda naquela lista.

## Decisão

- **Origem do pacote.** No catálogo (`workspaces.catalog`), em `overrides` e em `resolutions`, a versão é um intervalo de versão (`^1.2.3`, `>=1.2 <2`). `npm:outro@…`, `git+…`, `github:`, `file:`, `link:`, URL, `usuário/repositório` e tag móvel (`latest`) são recusados pelo `bun run check:deps`.
- **`overrides` e `resolutions` são dependência nova.** Uma entrada acrescentada a um deles pede a linha `Dependência nova: <pacote> — <motivo>`, mesmo que o pacote já esteja declarado, porque ela troca o código instalado sob um nome conhecido.
- **O que um módulo importa fora de `modules/`.** Um arquivo de `packages/domain/src/modules/<a>` importa, fora de `modules/`, só `platform/`, `ports/` e `deps.ts`; um teste de módulo também `testing/`. Com isso o módulo não importa `adapters/`, como a skill `arquitetura` já dizia, nem um arquivo da raiz de `src` que reexporte o interno de outro módulo.
- **Leitura dos imports.** O `check:boundaries` ignora o que está em comentário e lê o `import()` escrito com crase quando o caminho não tem interpolação.
- **Colunas obrigatórias.** `id` é a chave primária; `created_at` é `timestamptz` e `NOT NULL`; `workspace_id` é `NOT NULL` em toda tabela de domínio. As mesmas regras valem para o schema do Drizzle e para o banco que as migrations criam.
- **`Cargo.lock`.** É versionado e nasce no pull request do primeiro crate, porque o CI roda o Cargo com `--locked`.
- **O que muda em "O que os checks não barram" do ADR-0015:**
  - *Fronteiras:* escapam o `import()` com caminho montado (template com `${}`, variável) e o `require()`; no sentido contrário, texto de import dentro de uma string é acusado como se fosse import. Vale também para o import relativo que cai em outro pacote.
  - *Troca de pacote sem declarar:* só `npx -y` num script.
  - *Automação:* só `dependabot[bot]` e `renovate[bot]` são dispensados, dos checks de descrição, de testes, de dependências e de commits (#36); outra conta de automação, inclusive o GitHub App de um agente, não é.
  - *Banco:* o tipo de `id` e de `workspace_id` e as chaves estrangeiras não são conferidos. Plural irregular (`people`) passa; nomes como `series` são acusados por engano, e a mensagem diz como liberar.
  - *Rust:* sem mudança; o roteiro do revisor (`docs/REVIEW.md`) passa a dizer o que cada escape desliga.

## Alternativas rejeitadas

- **Ler os imports com um parser de TypeScript:** pede dependência nova para cobrir sintaxe que o código do repositório não usa (caminho montado em tempo de execução). A expressão regular cobre o que acontece, e o resto fica escrito no próprio script.
- **Proibir `overrides` e `resolutions`:** eles têm uso legítimo (fixar a versão de uma dependência transitiva com vulnerabilidade). Com a linha `Dependência nova:`, o uso fica à vista do fundador.
- **Dispensar `dependabot[bot]` e `renovate[bot]` só dos commits e do título, como pedia a #42:** essas contas só atualizam versão; não apagam teste nem acrescentam pacote. Mudar a dispensa não fecharia nenhum caso que acontece.
- **Conferir só o banco, sem o schema do Drizzle:** o teste de unidade roda sem banco e acusa com o nome que o autor escreveu; o de integração pega a diferença entre o schema e o SQL revisado. Os dois usam as mesmas regras.

## Consequências

- Trocar o pacote por trás de um nome passa a falhar ou a pedir a linha de justificativa, como acrescentar um pacote.
- Um módulo que precisa de algo de um adaptador recebe pela porta, por `deps`; um módulo que precisa de algo de outro módulo importa pelo `index.ts` dele, sem atalho por um arquivo da raiz.
- Tabela nova com `id` sem chave, `created_at` anulável ou de outro tipo, ou `workspace_id` anulável falha no teste, no Drizzle e no banco.

## Como é conferido

| Regra | Check |
| --- | --- |
| Versão do catálogo, de `overrides` e de `resolutions` é intervalo de versão | `bun run check:deps` (`scripts/check-deps.mjs`, `findSourceProblems`, com teste) |
| Entrada nova em `overrides` ou `resolutions` pede `Dependência nova:` | `scripts/check-new-deps.mjs`, em `bun run check:pr` e no workflow "Pull request format" |
| O que um módulo importa fora de `modules/`; imports lidos sem comentários e com crase | `bun run check:boundaries` (`scripts/check-boundaries.mjs`, com teste) |
| `id`, `created_at` e `workspace_id` | `packages/domain/src/schema.unit.test.ts` (schema do Drizzle) e `packages/domain/src/schema.int.test.ts` (banco das migrations) |
| `Cargo.lock` versionado | só revisão; `rust/README.md` diz, e `git check-ignore rust/Cargo.lock` não o acusa |

## Quando rever

- Um import montado em tempo de execução aparece no código do domínio: a leitura por texto deixa de bastar.
- Uma tabela de domínio precisa de `workspace_id` anulável: a regra pede um ADR que diga por quê.

## Em linguagem simples

Os programas que conferem o código passam a pegar três truques que antes só um revisor via: instalar outro pacote com o nome de um que já conhecemos, contornar a separação entre as partes do sistema por um arquivo do meio do caminho, e criar no banco uma coluna obrigatória com o tipo errado ou que aceita ficar vazia. O custo é quase nenhum: mudanças legítimas continuam possíveis, algumas com uma linha de justificativa a mais. O que os programas ainda não pegam continua escrito, para o revisor.
