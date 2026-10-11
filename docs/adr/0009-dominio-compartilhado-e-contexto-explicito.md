# ADR-0009: O domínio é um pacote compartilhado por API e worker, com transação e contexto de autenticação explícitos

Status: aceita; onde diz Redis, o servidor passou a ser o Valkey; o cliente continua o mesmo (ADR-0017)
Data: 2026-10-10
Origem: #6. Decidida por delegação do fundador; pode ser revista.

## Contexto

A mesma regra de negócio é usada por dois processos: a API, que atende pessoas, e o worker de execução, que age em nome de agents. Se cada um tiver a sua cópia, as regras divergem. Todo dado pertence a um workspace, e esquecer o filtro de workspace numa consulta é vazamento entre clientes.

## Decisão

- Regras de negócio, casos de uso, repositórios e políticas de acesso moram em `packages/domain`, divididos por módulo de feature (`src/modules/<módulo>`).
- Os apps são cascas de transporte: `apps/api` só tem HTTP e SSE, `apps/run-worker` só tem Temporal. Os dois chamam os mesmos casos de uso.
- Toda função que toca dados recebe por parâmetro as dependências (`deps`), quem está agindo (`auth`, que carrega o `workspaceId`) e, quando precisa, a transação (`tx`). Nada chega por singleton nem por contexto implícito.
- Todo repositório filtra por `auth.workspaceId`.
- Row Level Security do Postgres fica preparada pelo desenho das tabelas (`workspace_id` em todas) e desligada, até um teste de latência.

## Alternativas rejeitadas

- **Worker chamando a API por HTTP:** uma chamada de rede a mais em cada passo do agent, e a API vira ponto único de falha da execução.
- **Regra de negócio nos handlers da API:** o worker não consegue reaproveitar.
- **Transação e usuário por `AsyncLocalStorage`:** esquecer um contexto implícito vira bug em produção; esquecer um parâmetro vira erro de compilação.
- **Row Level Security como única barreira, já:** sem medir o custo por consulta, e mais difícil de depurar.

## Consequências

- As assinaturas ficam mais longas: `(deps, auth, input)` em todo caso de uso.
- Dentro de `db.transaction` só se usa o `tx`; uma consulta feita pelo pool ali dentro roda fora da trava, sem erro nenhum.
- Uma função que cruza workspaces de propósito leva `dangerously` no nome.
- Até a Row Level Security ser ligada, o filtro nos repositórios é a única barreira em execução.

## Como é conferido

- O Biome e `pnpm check:deps` barram Hono e Temporal em `packages/domain`, e `drizzle-orm`, `pg` e o cliente Redis em `apps/api`.
- `Deps` explícito já existe (`packages/domain/src/deps.ts`) e é usado por `checkHealth` e `greet`.
- **Falta no código:** `AuthContext`, o tipo `Tx` e o filtro por workspace ainda não existem, porque não há tabela de domínio. Entram com a primeira issue de dados (#9). `apps/run-worker` é um lugar reservado; entra com a issue #18.
- Quando existirem: um teste com dois workspaces prova o isolamento de cada repositório. O uso de `tx` dentro de transação é só revisão.

## Quando rever

Se o teste de latência mostrar que a Row Level Security é barata, ou se o worker precisar escalar ou ser implantado longe do banco da aplicação.

## Em linguagem simples

As regras do produto ficam escritas num lugar só e são usadas tanto pelo servidor que atende as pessoas quanto pelo que executa os agents. E toda consulta precisa dizer, de forma explícita, de qual cliente são os dados; assim, esquecer disso impede o código de compilar. O custo é um código um pouco mais repetitivo. O risco é esta ser, por enquanto, a única barreira entre os dados de clientes diferentes; uma segunda barreira, no próprio banco, está prevista.
