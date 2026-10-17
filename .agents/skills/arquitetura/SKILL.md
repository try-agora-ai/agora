---
name: arquitetura
description: 'Onde cada pedaço de código do Ágora mora e quem pode importar quem, no backend TypeScript (Hono, Drizzle, Temporal) e nos pacotes compartilhados. Use ao criar ou mover um módulo, rota, caso de uso, repositório, tabela, migration, evento da Room, workflow, activity ou adaptador de terceiro; ao decidir em que pasta um arquivo novo entra; ao revisar dependências entre pacotes; e quando um pedido tocar permissões, isolamento por workspace, transações, o log de eventos da Room ou SSE, mesmo que ninguém diga "arquitetura". Gatilhos: "onde coloco", "criar endpoint", "nova tabela", "novo módulo", "posso importar", "add a route", "new use case", "where does this go". Não cobre como escrever e rodar testes (use `testes`).'
metadata:
  revisada-em: "2026-10-15"
---

# Arquitetura do Ágora

O código de negócio mora num pacote só, `packages/domain`, dividido por módulo de feature. Os apps são cascas de transporte: `apps/api` traduz HTTP e SSE, `apps/run-worker` traduz Temporal, e os dois chamam os mesmos casos de uso. Toda função que toca dados recebe três coisas de forma explícita: as dependências (`deps`), quem está agindo (`auth`, que carrega o `workspaceId`) e, quando precisa, a transação (`tx`). Nada chega por contexto implícito ou por singleton, porque esquecer um parâmetro vira erro de compilação, e esquecer um contexto vira bug em produção.

O esqueleto já existe e é a referência para a forma: `apps/api/src/app.ts` (rotas encadeadas e `AppType`), `apps/api/src/routes/health.routes.ts` (handler), `packages/domain/src/modules/health/check-health.ts` (caso de uso), `packages/domain/src/platform/db/migrate.ts` (aplicador de migrations) e `apps/api/src/http/problem.ts`. Rooms, `appendEvent`, `policy`, `auth`, o SSE (`apps/api/src/routes/realtime.routes.ts`) e o Temporal (`apps/run-worker`, com as portas `AgentRuntime` e `RunLauncher`) já têm código; os exemplos abaixo continuam ilustrativos e não foram compilados.

## Limites

- Como escrever, organizar e rodar testes: chame a ferramenta Skill com `testes`.
- Os serviços em Rust (`rust/`) têm o próprio banco e as próprias regras; daqui só vale a fronteira: fala-se com eles por HTTP, com tipos gerados a partir do Rust.
- Estrutura da web (`apps/web`) além de "consome `contracts` e o cliente tipado da API" não está coberta.

## Onde mora

```
apps/
  api/src/                 # HTTP + SSE. Sem regra de negócio, sem Drizzle, sem SDK de terceiro.
    main.ts  config.ts  app.ts  client.ts  migrate.ts
    http/                  # factory.ts, problem.ts, validate.ts, middlewares/
    routes/                # <modulo>.routes.ts
    sse/
  run-worker/src/          # Temporal. Sem Hono.
    main.ts  config.ts  worker.ts
    workflows/             # determinístico; só orquestra
    activities/            # finas; chamam casos de uso
  web/                     # React. Importa contracts e o tipo do cliente da API.
  connectors/              # outro serviço, outro banco
packages/
  contracts/src/           # só Zod: requests, responses, eventos da Room, problem, ids, nomes de fila
  domain/
    migrations/            # SQL gerado e revisado
    src/
      index.ts             # API pública do pacote
      deps.ts              # type Deps
      schema.ts            # reúne as tabelas dos módulos para o Drizzle Kit
      testing/             # exportado como @agora/domain/testing; ver a skill `testes`
      modules/<modulo>/    # rooms, identity, agents, runs, policy, ...
        index.ts           # API pública do módulo
        <caso-de-uso>.ts   # post-message.ts, append-event.ts
        <modulo>.repo.ts   # únicas funções que tocam as tabelas do módulo
        <modulo>.schema.ts # tabelas Drizzle do módulo
        errors.ts
      platform/            # db/ (create-db.ts, migrate.ts, tx.ts), redis.ts, logger.ts, clock.ts, result.ts, auth-context.ts, ids.ts
      ports/               # agent-runtime.ts, identity-provider.ts, mailer.ts, model-provider.ts, run-launcher.ts
      adapters/            # better-auth/, pi/, openai/, temporal/: únicos lugares que importam o SDK
rust/                      # workspace Cargo: núcleo de dados e cofre de credenciais
```

| O que é | Onde mora | Forma |
| --- | --- | --- |
| Formato de request, response, evento, erro | `packages/contracts` | Schema Zod; a web e a API importam o mesmo |
| Tabela | `modules/<m>/<m>.schema.ts` | `workspace_id` obrigatório, chave estrangeira composta com ele; nome no singular, `snake_case`, `id`, `created_at`, datas em `timestamptz` (um teste confere) |
| Consulta | `modules/<m>/<m>.repo.ts` | `(db ou tx, auth, ...)`; filtra por workspace com `inWorkspace` |
| Regra de negócio | caso de uso do módulo | `(deps, auth, input) => Promise<Result<T, E>>` |
| Decisão de acesso | `modules/policy/` | função pura `canX(actor, fatos)`; nega por padrão |
| Escrita no log da Room | `modules/rooms/append-event.ts` | único escritor |
| Handler HTTP | `apps/api/src/routes/` | valida, chama um caso de uso, mapeia |
| Erro HTTP | `apps/api/src/http/problem.ts` | `problem(c, ...)`, RFC 9457 |
| Workflow e activity | `apps/run-worker/src/` | workflow orquestra; activity chama caso de uso |
| Terceiro (pi, Better Auth, OpenAI, email) | `ports/` + `adapters/` | interface nossa; SDK só no adaptador |
| Configuração | `config.ts` de cada app | Zod na partida; único lugar com `process.env` |

## Quem pode importar quem

| Pacote ou pasta | Pode importar | Não pode importar |
| --- | --- | --- |
| `packages/contracts` | `zod` | qualquer coisa do repositório |
| `packages/domain` | `contracts`, `drizzle-orm`, `pg`, cliente Redis; `@temporalio/client` só em `adapters/temporal/` (ADR-0034) | `hono`, os outros `@temporalio/*`, `apps/*` |
| `modules/<a>` | `modules/<b>/index.ts`, `platform/`, `ports/` | arquivos internos de outro módulo; `adapters/` |
| `apps/api` | `domain` (API pública), `contracts`, `hono` | `drizzle-orm`, `pg`, SDK de terceiro, outros `apps/*` |
| `apps/run-worker/workflows` | `@temporalio/workflow`, `contracts`, `import type` das activities | `domain`, `node:*`, qualquer coisa com I/O |
| `apps/run-worker/activities` | `domain`, `contracts` | `hono` |
| `apps/web` | `contracts`, `hono/client` (em runtime, para montar o cliente), `import type` de `@agora/api/client` | `domain`, e qualquer valor de `apps/api` |

Essas fronteiras são impostas por ferramenta onde dá, e todas rodam no `bun run verify`:

- `exports` de cada `package.json`: de outro pacote, só o que ele exporta.
- `noRestrictedImports` do Biome (`biome.json`): o import por nome de pacote, inclusive `@agora/domain/src/**` nas apps.
- `bun run check:deps` (`scripts/check-deps.mjs`): cada pacote tem uma lista do que pode declarar, por campo (`dependencies`, `devDependencies` e os demais); o que não está na lista é recusado. Dependência nova pede uma linha ali, à vista na revisão, e pacote novo sem lista falha.
- `bun run check:boundaries` (`scripts/check-boundaries.mjs`): o import relativo que cai em outro pacote (`../../contracts/src/…`), que contornaria todas as regras acima, e a fronteira entre módulos do domínio: um módulo importa outro pelo `index.ts` dele e, fora de `modules/`, só `platform/`, `ports/` e `deps.ts` (os testes também `testing/`), nunca `adapters/`.

A lista de todos os checks, e do que eles não barram, está no ADR-0015. Se um check acusar um import, o caminho é mover o código, não silenciar a regra.

A web importa só o tipo `AppType`, mas a checagem de tipos dela compila o código-fonte de `api` e de `domain` para resolvê-lo. Por isso `apps/web` tem `@agora/api` em `devDependencies` e os tipos do Node no `tsconfig`, e um erro de tipo no domínio também quebra o `typecheck` da web.

## Como decidir

| Situação | Escolha |
| --- | --- |
| O código decide algo sobre o produto | Caso de uso em `modules/<m>/`. Na dúvida entre handler e caso de uso, é caso de uso. |
| Dois módulos precisam da mesma consulta | Fica no módulo dono da tabela e é exportada pelo `index.ts` dele. |
| Preciso de dados de outro serviço (connectors, núcleo em Rust) | Chamada HTTP por uma porta em `ports/`. Nunca ler a tabela do outro serviço. |
| Vou ler, decidir e alterar uma linha que já existe | Transação com `SELECT ... FOR UPDATE`, ou `UPDATE ... WHERE status = ... RETURNING` quando for transição simples de estado. |
| Vou mudar algo que os membros da Room veem | Evento pelo `appendEvent`; projeções atualizadas na mesma transação. |
| Falha que o chamador deve tratar | `Result` com `code`. |
| Bug, invariante quebrada, infraestrutura fora | Exceção; sobe até o `onError` da API ou até a activity. |
| Preciso de uma biblioteca de terceiro com I/O | Porta em `ports/`, implementação em `adapters/`, fake para teste. |
| Coluna nova obrigatória em tabela com dados | Duas migrations em deploys separados: anulável agora, `NOT NULL` depois do backfill. |

## Forma mínima

Uma fatia completa, do contrato ao evento. Ilustrativo; a versão real e menor da mesma forma está em `health.routes.ts` e `check-health.ts`.

Um caso de uso com erro de domínio possível devolve `Result`. Um que não pode falhar devolve o valor direto, como `checkHealth` devolve `HealthReport`: embrulhar em `Result` um valor que nunca é erro só cria um ramo morto em quem chama.

```ts
// packages/contracts/src/rooms.ts
export const PostMessageBody = z.object({ eventId: z.uuid(), text: z.string().min(1) });
export const MessageDto = z.strictObject({ seq: z.number().int(), eventId: z.uuid(), text: z.string() });
```

```ts
// apps/api/src/routes/rooms.routes.ts — chained routes, so the client type can see them
export const roomsRoutes = (deps: Deps) =>
  factory.createApp().post("/:roomId/messages", validate("json", PostMessageBody), async (c) => {
    const result = await postMessage(deps, c.get("auth"), {
      roomId: c.req.param("roomId"),
      ...c.req.valid("json"),
    });
    if (!result.ok) return problem(c, roomProblem(result.error));
    return c.json(toMessageDto(result.value), 201);
  });
```

```ts
// packages/domain/src/modules/rooms/post-message.ts
export async function postMessage(deps: Deps, auth: AuthContext, input: PostMessageInput) {
  const facts = await loadRoomFacts(deps.db, auth, input.roomId);
  if (!facts) return err({ code: "room_not_found" as const });
  if (!canPost(auth.actor, facts)) return err({ code: "room_not_found" as const }); // a non-member gets 404

  const stored = await appendEvent(deps, auth, {
    roomId: input.roomId,
    eventId: input.eventId,
    type: "message.posted",
    payload: { text: input.text },
  });
  if (!stored.ok) return stored;

  await deps.roomBus.announce(input.roomId, stored.value.seq); // after the commit
  return stored;
}
```

```ts
// packages/domain/src/modules/rooms/append-event.ts — the only writer of the log
export async function appendEvent(deps: Pick<Deps, "db">, auth: AuthContext, input: NewRoomEvent) {
  return deps.db.transaction(async (tx) => {
    const room = await lockRoom(tx, auth, input.roomId); // SELECT ... FOR UPDATE on the Room row
    if (!room) return err({ code: "room_not_found" as const });
    const existing = await findEventByEventId(tx, auth, input.roomId, input.eventId);
    if (existing) return ok(existing); // a resend returns the existing event and does not consume a seq
    const seq = await incrementLastSeq(tx, auth, input.roomId); // UPDATE ... SET last_seq = last_seq + 1 RETURNING
    return ok(await insertEvent(tx, auth, { ...input, seq }));
  });
}
```

```ts
// packages/domain/src/modules/rooms/rooms.repo.ts
export async function insertEvent(tx: Tx, auth: AuthContext, e: NewRoomEvent & { seq: number }) {
  const [row] = await tx.insert(roomEvent).values({ ...e, workspaceId: auth.workspaceId }).returning();
  return row;
}
```

## Regras

- Nada é exportado "para depois". Export sem uso falha no `bun run check:unused`, inclusive na API pública dos pacotes (`index.ts` de `domain`, `contracts` e `@agora/domain/testing`): o item público nasce no mesmo pull request em que ganha o primeiro uso. Uso em teste conta; uso inventado só para o check passar é achado de revisão.
- O handler faz quatro coisas: lê `auth`, lê a entrada validada, chama um caso de uso e mapeia o resultado. Uma quinta coisa é sinal de regra de negócio no lugar errado, e o worker não vai conseguir reaproveitá-la.
- A resposta sai de um mapeador (`toXDto`) que monta um objeto literal. Devolver a linha do banco expõe toda coluna nova sem ninguém decidir, e o tipo do cliente confirma o vazamento.
- Todo repositório recebe `auth` e filtra por `auth.workspaceId` com `inWorkspace`. É a barreira que impede um workspace de ler outro; uma função que cruza workspaces de propósito leva `dangerously` no nome e um comentário com o motivo.
- Sonda de infraestrutura não recebe `auth`. `checkHealth(deps)` só pergunta ao Postgres e ao Redis se estão no ar e não lê dado de workspace nenhum, então não há de quem limitar. A exceção vale só para isso; qualquer função que leia uma tabela de domínio recebe `auth`.
- Quem precisa de transação recebe `Tx` por parâmetro, e dentro de `db.transaction` só se usa o `tx`. Uma consulta feita com `deps.db` ali dentro roda em outra conexão, fora do lock e do rollback, sem erro nenhum.
- Nada de I/O externo dentro de transação (modelo, Better Auth, Redis, Temporal). A transação segura o lock da Room; uma chamada lenta ali para a Room inteira.
- `appendEvent` é o único caminho de escrita em `room_event`. O `seq` vem de travar a linha da Room e incrementar `last_seq` na mesma transação do insert; qualquer outro caminho quebra a ordem que todos os membros e os agents veem.
- Unicidade e idempotência são garantidas por constraint no banco. A checagem em código serve para devolver um erro legível, não para garantir; "consulta e depois insere" duplica sob concorrência.
- O aviso no Redis sai depois que a transação retornou, e carrega só `{ roomId, seq }`. Quem recebe lê o conteúdo do Postgres; o Redis pode perder mensagem.
- Permissão é decidida em `modules/policy/`, por funções puras `canX`. Rota ou caso de uso que compara papéis por conta própria cria uma segunda regra que vai divergir da primeira.
- Quem não pode ver um recurso recebe 404, igual a um recurso que não existe. Um 403 revela que a Room existe.
- Funções de domínio que podem falhar devolvem `Result` como objeto simples (`{ ok, value }` ou `{ ok, error: { code } }`), sem classes nem métodos. O valor atravessa o Temporal como JSON, e uma instância de classe chega do outro lado sem os métodos.
- Todo `switch` sobre `error.code` termina em `default: return assertNever(error)`. Sem isso, um código novo cai no ramo genérico e vira 500.
- Erro HTTP só por `problem(c, ...)`, com `code` da lista fechada em `contracts`. A web decide pelo `code`; `title` e `detail` são texto para gente.
- SDK de terceiro só dentro do adaptador dele, e os tipos do SDK não aparecem em `ports/`. É o que permite trocar o Better Auth, pi ou o provedor de modelos sem tocar no domínio.
- Workflow só orquestra: não importa `domain`, não lê relógio nem ambiente, e passa ids, não conteúdo. O histórico de um workflow é reexecutado; qualquer coisa não determinística quebra execuções abertas.
- Activity é fina e idempotente, e revalida a permissão antes de agir. Ela pode rodar duas vezes, e a pessoa pode ter saído da Room entre o início e o post.
- Migration: o schema é descrito em Drizzle, o SQL é gerado e lido por alguém, e é o SQL revisado que vale. Não use `drizzle-kit push` fora de um banco descartável.
- Esquema de evento da Room só evolui por adição. Eventos antigos nunca são reescritos, então todo leitor precisa continuar entendendo os formatos velhos.

## Certo e errado

```ts
// WRONG: rule and query in the handler; database row in the response
.post("/:roomId/messages", async (c) => {
  const member = await db.select().from(roomMember).where(eq(roomMember.userId, c.get("auth").userId));
  if (member[0]?.role !== "admin") return c.json({ error: "forbidden" }, 403);
  const row = await db.insert(roomEvent).values(await c.req.json()).returning();
  return c.json(row[0]);
})

// RIGHT: validate, one use case, map
.post("/:roomId/messages", validate("json", PostMessageBody), async (c) => {
  const result = await postMessage(deps, c.get("auth"), { roomId: c.req.param("roomId"), ...c.req.valid("json") });
  if (!result.ok) return problem(c, roomProblem(result.error));
  return c.json(toMessageDto(result.value), 201);
})
```

```ts
// WRONG: inside the transaction, uses the pool; the query sees neither the lock nor the insert
await deps.db.transaction(async (tx) => {
  await lockRoom(tx, auth, roomId);
  const last = await findLastEvent(deps.db, auth, roomId);
});

// RIGHT: everything through tx
await deps.db.transaction(async (tx) => {
  await lockRoom(tx, auth, roomId);
  const last = await findLastEvent(tx, auth, roomId);
});
```

```ts
// WRONG: the workflow imports the domain and decides on data it read directly
import { postMessage } from "@agora/domain";

// RIGHT: the workflow calls the activity through a proxy and only knows the type
import type * as activities from "../activities/index.ts";
const { generateReply, postReply } = proxyActivities<typeof activities>({ startToCloseTimeout: "10 minutes" });
```

## Armadilhas

- 2026-10-10 — Rota registrada em instrução solta, fora do encadeamento → compila e responde, mas some do tipo do cliente; a web só acusa quando alguém tentar usá-la. Verifique que `AppType` é o tipo de retorno de `createApp` e que toda rota está na cadeia.
- 2026-10-10 — Rota literal depois de rota com parâmetro no mesmo prefixo (`/rooms/search` depois de `/rooms/:roomId`) → responde "Room não encontrada". Literal vem antes.
- 2026-10-10 — Middleware de autenticação aplicado rota por rota → uma rota nova esquece e fica pública. Autenticação fica na fronteira do sub-app.
- 2026-10-10 — O cliente tipado `hc` só tipa; nada valida a resposta em runtime. Um 500 chega à web tipado como sucesso se o código não checar `res.ok`.
- 2026-10-10 — `seq` em coluna `bigint` chega como string pelo driver `pg` → "10" ordena antes de "9". Defina o modo numérico da coluna e teste com mais de dez eventos.
- 2026-10-10 — O migrator do Drizzle roda todas as migrations pendentes numa transação só → `CREATE INDEX CONCURRENTLY` falha. O aplicador do projeto roda um arquivo por transação e aceita um marcador de "sem transação"; índice concorrente vai num arquivo próprio com esse marcador.
- 2026-10-16 — Marcador `-- agora:no-transaction` fora da primeira linha → vira comentário comum e o arquivo roda em transação; e um arquivo com o marcador que tem dois comandos e falha no segundo deixa o primeiro aplicado sem registro, e a próxima execução falha com "already exists" → o marcador vai na primeira linha e o arquivo leva um único comando. Se um falhar no meio, desfaça à mão o que ele aplicou (índice inválido: `DROP INDEX CONCURRENTLY`) e rode de novo.
- 2026-10-16 — Duas branches criam migrations e a de número menor entra depois → o aplicador recusa o arquivo pendente com nome anterior ao último aplicado, sem aplicar nada → gere a migration de novo sobre a `development` (`docs/ORCHESTRATION.md`, "Número repetido de migration ou de ADR"). Ele também recusa um arquivo aplicado que sumiu da pasta e uma pasta sem `.sql`.
- 2026-10-10 — Índice `CONCURRENTLY` que falhou fica inválido, e uma segunda tentativa com `IF NOT EXISTS` "passa" → confira em `pg_index` que `indisvalid` é verdadeiro.
- 2026-10-10 — Id de workflow determinístico não impede reexecução: com a política padrão, iniciar de novo um id já concluído roda o agent outra vez. Inicie com a política que rejeita duplicata e trate "já iniciado" como sucesso.
- 2026-10-10 — Workflow novo não exportado em `workflows/index.ts` → o início funciona e a execução fica parada para sempre.
- 2026-10-10 — Erro dentro do callback de `streamSSE` não passa pelo `onError` do app → o callback precisa de `try/catch` e log próprios.
- 2026-10-10 — `catch (e) { return err(e as Error) }` em volta de um caso de uso transforma bug em erro de negócio. `try/catch` só em adaptador de terceiro.
- 2026-10-10 — Canal de Pub/Sub do Redis ignora o número do banco → ambientes que dividem o mesmo Redis precisam de prefixo no nome do canal.
- 2026-10-11 — O servidor é o Valkey 9.1, não o Redis (ADR-0017); onde esta skill diz Redis, é ele. O cliente continua `@redis/client`, só importado em `platform/redis.ts`. Exemplo da internet com comando mais novo que o Redis 7.2 pode não existir no Valkey → só entra com teste de integração contra o servidor.

## Decisões que podem mudar

As escolhas de engenharia vigentes estão nos ADRs, em `docs/adr/` (o índice é o `README.md` de lá), cada uma com as alternativas rejeitadas e com o sinal que a reabre. São decisões de engenharia, não regras de produto. Se uma delas atrapalhar, proponha um ADR novo que a substitua, em vez de contornar em silêncio. Uma decisão de arquitetura nova entra como ADR no mesmo pull request que a aplica.

Os que mais pesam nesta skill: ADR-0003 (migrations e aplicador próprio), ADR-0005 (SSE mais HTTP), ADR-0009 (domínio compartilhado; `tx` e `auth` explícitos; Row Level Security preparada e desligada), ADR-0010 (`seq` por trava e contador), ADR-0011 (`Result` e RFC 9457) e ADR-0013 (ids com prefixo).

Ainda sem ADR, por serem detalhes de implementação que nenhuma issue exercitou:

1. Mudança em workflow com execuções abertas por `patched()`; Worker Versioning fica para quando houver deploy que o suporte.
2. Sem `Last-Event-ID`, o SSE informa o `seq` atual e o cliente busca o histórico por HTTP.

## Verificação

```
bun run typecheck        # every package; the web compiles against AppType
bun run lint             # Biome, with the restricted import rules
bun run check:deps       # each package.json against "Quem pode importar quem", the version catalog and install scripts
bun run check:boundaries # no relative import into another package; a domain module imports another only through its index.ts
bun run check:unused     # knip: files, exports and dependencies nobody uses
bun run check:patterns   # disabled tests and a catch that only holds a comment
bun run db:migrate       # applies the migrations; running it twice is not an error
```

`bun run verify` roda todos menos o último, mais os testes e o build. Só prossiga quando passarem sem aviso (`bun run check:glossary` falha se achar um sinônimo que o glossário manda não usar). Se o pull request muda `architecture/`, rode também `bun run arch:validate`. Ao criar uma fronteira nova (pacote, pasta com regra de import), acrescente-a em `biome.json` e em `scripts/check-deps.mjs` (ou `scripts/check-boundaries.mjs`) no mesmo pull request, senão ela vale só no papel.

## Checklist

- [ ] O arquivo novo está na pasta da tabela "Onde mora", e nenhum import viola "Quem pode importar quem".
- [ ] O handler só valida, chama um caso de uso e mapeia; a rota está encadeada.
- [ ] Entrada validada por schema de `contracts`; saída montada por mapeador.
- [ ] Toda consulta nova a tabela de domínio está num `*.repo.ts`, recebe `auth` e usa `inWorkspace`.
- [ ] Tabela nova tem `workspace_id` e chave estrangeira composta.
- [ ] Nenhuma chamada externa dentro de transação; dentro dela só se usa `tx`.
- [ ] Mudança visível na Room passa por `appendEvent`, com `event_id` vindo de quem chamou; o aviso no Redis sai depois do commit.
- [ ] Permissão decidida por função de `modules/policy/`; não membro recebe 404.
- [ ] Falha esperada devolve `Result` com `code` (quem não pode falhar devolve o valor direto); erro HTTP sai por `problem()`.
- [ ] SDK de terceiro só no adaptador; existe porta e fake.
- [ ] Workflow sem import de `domain` e exportado no `index.ts`; activity idempotente e com timeout.
- [ ] Migration aditiva, lida por alguém; passo destrutivo e índice concorrente em arquivos separados.
- [ ] Evento novo ou alterado continua compatível com os antigos.
- [ ] Decisão de arquitetura nova tem ADR em `docs/adr/`; peça nova ou movida está em `architecture/`.
- [ ] Testes escritos conforme a skill `testes`.

## Referências

- `references/temporal.md` — leia ao criar ou alterar um workflow ou uma activity.
- `references/sse.md` — leia ao mexer no endpoint de eventos em tempo real ou no aviso pelo Redis.
- `docs/adr/` — o porquê das escolhas e o que foi rejeitado. `docs/GLOSSARY.md` — o nome de cada conceito. `architecture/` — as peças do sistema e os fluxos, em LikeC4.
- Documentação pública: [Hono, boas práticas](https://hono.dev/docs/guides/best-practices) e [RPC](https://hono.dev/docs/guides/rpc); [Temporal, determinismo em TypeScript](https://docs.temporal.io/develop/typescript/core-application); [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457).
