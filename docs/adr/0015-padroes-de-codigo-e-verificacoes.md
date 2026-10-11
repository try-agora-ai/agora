# ADR-0015: Os padrões de código são impostos por verificações que falham, e o código é escrito em inglês

Status: proposta
Data: 2026-10-11
Origem: #41 (pedido do fundador, antes do primeiro código de produto)

## Contexto

Quem escreve o código é, na maior parte, um agente. Os defeitos medidos nesse tipo de código são conhecidos: teste enfraquecido para passar, pacote inventado, código duplicado ou morto, erro engolido, escopo inflado. Regra só escrita é esquecida; regra que quebra o CI é cumprida (ADR-0008). O repositório ainda é pequeno, então o código existente pode nascer dentro do padrão. Este ADR completa o ADR-0008, que deixava em aberto a fronteira entre módulos do domínio e o teste de `scripts/check-deps.mjs`.

## Decisão

- **Idioma.** Em inglês: código, nomes de arquivos, funções e variáveis, comentários, mensagens de erro e de lint, nomes de teste, saída de scripts, textos de interface, mensagens de commit e títulos de pull request. Em português, com termos técnicos em inglês: issues, descrições de pull request, ADRs, skills, `AGENTS.md`, README e demais documentos. Exceção: arquivo de migration já aplicado (`packages/domain/migrations/*.sql`) não é traduzido nem tocado, porque o aplicador recusa arquivo alterado depois de aplicado (ADR-0003); o `0000_init.sql` fica com os comentários em português, e migration nova nasce em inglês.
- **Tudo falha.** Não existe regra em modo de aviso: o lint roda com `--error-on-warnings`.
- **Tipos e erros.** Proibidos: `any` explícito; conversão de tipo forçada (`as`, exceto `as const`, e `!`); bloco vazio, inclusive `catch`; promise solta.
- **Configuração.** `process.env` só é lido em `apps/*/src/config.ts`, `apps/web/vite.config.ts`, `tests/config.ts` e `scripts/`.
- **Fronteiras.** Um módulo de `packages/domain/src/modules/<a>` só importa outro pelo `index.ts` dele; `platform/` e `ports/` não importam módulos. Sem ciclo de import e sem dependência não declarada.
- **Código morto.** Arquivo, export e dependência sem uso falham. Vale também para a API pública dos pacotes: um export entra quando alguém o usa.
- **Testes protegidos.** Apagar arquivo de teste, remover caso de teste ou reduzir asserções falha, salvo com a linha `Testes alterados: <motivo>` na descrição do pull request.
- **Dependência nova.** Acrescentar dependência a qualquer `package.json` falha, salvo com uma linha `Dependência nova: <pacote> — <motivo>` por pacote.
- **Versões num lugar só.** Toda versão fica no catálogo de `pnpm-workspace.yaml` (`catalogMode: strict`); o `package.json` escreve `catalog:`.
- **Banco.** Nomes em `snake_case`, tabela no singular, `id` e `created_at` em toda tabela, `workspace_id` em toda tabela de domínio, datas sempre `timestamptz`.
- **Commits e títulos de pull request.** `<tipo>: <assunto>`, com tipo convencional e assunto em inglês, no imperativo, sem ponto final. Os commits anteriores a esta decisão não são reescritos.
- **Comentários.** Comenta-se o porquê, a invariante e o que parece erro mas é de propósito, citando a decisão. Não se comenta o que o código já diz nem a história da mudança, e não fica código desativado em comentário.
- **Rust.** `rustfmt`, `clippy` com avisos como erro, e `unwrap` e `expect` negados fora de teste.
- **Exceções.** Código de terceiros copiado (`apps/web/src/components/ui` e o que o `biome.json` já excluía) fica fora de tudo. `experiments/` é código de investigação, com lockfile próprio e fora do workspace: passa pelo formatador e pelo lint, menos as regras de `as`, de bloco vazio e de `process.env`, e fica fora de código morto, fronteiras e catálogo. O motivo: ele registra o que uma investigação mediu e não vira dependência do produto; reescrevê-lo para caber nas regras mudaria a evidência.

## Alternativas rejeitadas

- **Limite numérico de linhas por arquivo ou função:** não há evidência de que ajude; o revisor aponta a forma (`docs/REVIEW.md`).
- **Comentário obrigatório por função:** gera comentário que repete o código.
- **Cobertura mínima em porcentagem:** mede linha executada, não defeito pego; o revisor muta a implementação.
- **Modo de aviso para regra nova:** aviso se acumula e ninguém lê.
- **Detectar idioma por máquina:** falso positivo recorrente (nomes próprios, termos do produto). Fica como regra e na revisão.
- **Fronteira entre módulos por `noRestrictedImports`:** o Biome compara o texto do import, não o arquivo que ele resolve; `../../x` escapa. Um script pequeno resolve o caminho.
- **dependency-cruiser, commitlint:** uma dependência a mais para o que um script de poucas linhas, com teste, faz.
- **Código copiado medido por ferramenta (jscpd e similares):** fica para quando houver código de produto suficiente para calibrar.

## Consequências

- Um pull request falha por motivos que antes passavam; a mensagem de cada check diz o que fazer.
- Tirar um teste ou acrescentar um pacote continua possível, mas fica escrito na descrição, à vista do fundador.
- Três das regras de lint (`as`, promise solta, promise mal usada) estão no grupo `nursery` do Biome: podem mudar de nome ou de comportamento numa atualização.
- A proteção dos testes conta casos e asserções por arquivo; tirar uma linha de uma tabela de `it.each` não é percebido. Fica para a revisão.
- Um export público só existe enquanto é usado: quem precisa de um tipo do domínio acrescenta o export no mesmo pull request.

## Como é conferido

| Regra | Check |
| --- | --- |
| Sem `any`, sem `as`, sem `!`, sem bloco vazio, sem promise solta | `pnpm lint`: `noExplicitAny`, `noUnsafeTypeAssertion`, `noNonNullAssertion`, `noEmptyBlockStatements`, `noFloatingPromises`, `noMisusedPromises` |
| `process.env` só na configuração | `pnpm lint`: `noProcessEnv`, com as exceções em `overrides` do `biome.json` |
| Sem ciclo e sem dependência não declarada | `pnpm lint`: `noImportCycles`, `noUndeclaredDependencies` |
| Nada em modo de aviso | `pnpm lint` roda `biome ci --error-on-warnings` |
| Fronteira entre módulos do domínio | `pnpm check:boundaries` (`scripts/check-boundaries.mjs`, com teste) |
| Fronteiras entre pacotes e catálogo de versões | `pnpm check:deps` (`scripts/check-deps.mjs`, agora com teste) |
| Código morto | `pnpm check:unused` (knip, `knip.json`) |
| Padrões de banco | `packages/domain/src/schema.unit.test.ts`, que lê o schema do Drizzle |
| Testes protegidos | `scripts/check-test-protection.mjs`, no workflow "Formato do pull request" |
| Dependência nova | `scripts/check-new-deps.mjs`, no mesmo workflow |
| Formato de commits e do título | `scripts/check-commits.mjs`, no mesmo workflow |
| Rust | job "Rust" do CI, `rust/Cargo.toml` (`[workspace.lints]`), `rust/clippy.toml`, `rust/rustfmt.toml`. **Nunca executado:** ainda não há crate, e o job só roda os comandos quando houver um |
| Idioma, comentários, tamanho e forma, escopo | só revisão, pelo roteiro de `docs/REVIEW.md` |

Os quatro primeiros checks de script e o lint rodam em `pnpm verify` e no CI. Os três que leem a descrição e os commits rodam só no pull request; antes de abrir, `pnpm check:pr <arquivo>` roda todos.

## Quando rever

- Uma regra gera falso positivo pela terceira vez: reescreve-se a regra, não se cria exceção por arquivo.
- `pnpm verify` passa de um minuto por causa dos checks novos.
- O Biome promove ou remove uma das regras `nursery`.
- Entra o primeiro crate Rust: confere-se o que aqui foi escrito sem executar.

## Em linguagem simples

Combinamos como o código deve ser escrito e pusemos programas para conferir isso sozinhos a cada mudança. Se alguém, pessoa ou agente, tentar apagar um teste, incluir um pacote novo sem avisar, esconder um erro ou deixar código sem uso, a mudança é recusada com uma mensagem que diz como consertar. O código passa a ser todo em inglês; as conversas e os documentos continuam em português. O custo é que algumas mudanças legítimas pedem uma linha de justificativa a mais, que você lê na descrição. O risco é uma regra reclamar sem razão; quando isso se repetir, a regra é corrigida, não desligada.
