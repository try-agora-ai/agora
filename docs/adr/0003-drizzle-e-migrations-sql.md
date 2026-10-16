# ADR-0003: O acesso ao Postgres é por Drizzle, com migrations em SQL revisado e aplicador próprio

Status: aceita
Data: 2026-10-10
Origem: #6. A parte do aplicador próprio foi decidida por delegação do fundador e pode ser revista.

## Contexto

O log de eventos das Rooms depende de transações e travas escritas com cuidado. O schema muda com frequência e quem escreve as mudanças é um agente; o SQL que vai rodar em produção precisa ser lido por alguém. O migrator do Drizzle aplica todas as migrations pendentes numa transação só, o que impede `CREATE INDEX CONCURRENTLY`.

## Decisão

- Consultas com Drizzle ORM e o driver `pg`. SQL cru (`sql`) onde o builder não alcança.
- O schema é descrito em Drizzle, nos arquivos `<módulo>.schema.ts` de `packages/domain`.
- `pnpm db:generate` (Drizzle Kit) gera o SQL em `packages/domain/migrations/`. Alguém lê o SQL, e é o arquivo versionado que vale.
- `pnpm db:migrate` usa o aplicador do projeto (`packages/domain/src/platform/db/migrate.ts`): um arquivo por transação, na ordem do nome, registrado com checksum na tabela `agora_migrations`.
- Arquivo já aplicado não é editado. Arquivo que não pode rodar em transação começa com `-- agora:no-transaction`.
- `drizzle-kit push` não é usado fora de um banco descartável.

## Alternativas rejeitadas

- **Migrator do Drizzle:** uma transação para todas as pendentes; não cria índice sem bloqueio.
- **Kysely:** bom builder, mas sem schema em TypeScript.
- **Prisma:** na data da decisão, a versão corrente era candidata a lançamento de uma reescrita.
- **Sequelize:** é o legado que a Dust carrega; a versão nova está em alpha há anos.
- **SQL puro sem builder:** mais código à mão e nenhum tipo derivado do schema.

## Consequências

- O aplicador é código nosso, com testes próprios, e precisa ser mantido.
- Índice concorrente vai num arquivo próprio, com o marcador.
- Coluna obrigatória nova em tabela com dados pede duas migrations em deploys separados.
- O Drizzle está na 0.45; a 1.0 muda o formato das migrations e pede uma migração planejada.

## Como é conferido

- `packages/domain/src/platform/db/migrate.int.test.ts`: aplica do zero, não reaplica, respeita a ordem dos nomes (não a do sistema de arquivos), aplica uma vez só com seis aplicadores simultâneos, desfaz a que falha, recusa arquivo alterado, arquivo pendente anterior ao último aplicado, arquivo aplicado que sumiu e pasta sem `.sql`, e cria índice concorrente com o marcador.
- `.gitattributes` mantém os `.sql` com fim de linha LF, porque o checksum é dos bytes do arquivo.
- A regra `noRestrictedImports` do Biome e `pnpm check:deps` barram `drizzle-orm` e `pg` em `apps/api`.
- Os testes de integração criam o banco a partir das migrations reais (`tests/global-setup.ts`).
- "Alguém lê o SQL" e "sem `drizzle-kit push`": só revisão.
- Ainda não existe tabela de domínio: a migration inicial é vazia. As lacunas conhecidas do aplicador foram fechadas em #28 e #29.

## Quando rever

Quando o Drizzle 1.0 sair como versão estável, ou se o aplicador próprio passar a exigir recursos (reversão, squash) que uma ferramenta pronta já tenha.

## Em linguagem simples

Toda mudança na estrutura do banco vira um arquivo de texto que alguém lê antes de aplicar, e um programa pequeno nosso aplica esses arquivos um por vez. Isso evita travar o banco em mudanças grandes. O custo é manter esse programa. O risco é a biblioteca de banco ainda não ter chegado à versão 1.0: quando chegar, haverá um trabalho de atualização.
