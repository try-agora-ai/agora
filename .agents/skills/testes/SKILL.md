---
name: testes
description: Disciplina de testes do Ágora — que tipo de teste cabe em cada situação, como escrevê-lo contra Postgres e Redis reais e em que ordem trabalhar com o teste antes do código. Use ao escrever ou alterar qualquer teste, ao começar a implementar uma issue, ao corrigir um bug, ao investigar um teste instável ou lento, ao decidir entre unidade, integração, workflow ou fim a fim, e ao criar factories ou fakes. Gatilhos: "escreve o teste", "testa isso", "corrige o bug", "teste falhando", "teste instável", "flaky", "TDD", "write a test", "add tests", "fix failing test", "mock", "factory", "vitest", "playwright". Não cobre onde o código de produção mora nem as fronteiras entre módulos e pacotes (use `arquitetura`).
metadata:
  revisada-em: "2026-10-10"
---

# Testes

O teste vem antes do código, uma fatia por vez, e você o vê falhar pelo motivo certo antes de implementar. A maioria dos testes é de integração, contra Postgres e Redis reais, pela interface pública do que está sendo testado. Só se simula o que é de terceiros.

> O repositório ainda não tem código. Os trechos abaixo são **ilustrativos** e não foram compilados. Quando existir uma implementação de referência, esta skill passa a apontar para ela em vez de copiá-la.

## Limites

- Onde mora cada arquivo de produção, o que cada pacote pode importar, como escrever um caso de uso ou uma rota: chame a ferramenta Skill com `arquitetura`.
- Esta skill não define regras de produto. Os valores esperados de um teste de permissão vêm da issue; se a issue não diz, pergunte antes de inventar.

## Ciclo de trabalho

Siga na ordem. Cada passo tem um portão.

1. **Escolha uma fatia.** Um comportamento observável, do tamanho de um critério de aceite. Não escreva vários testes de uma vez "para adiantar": testes escritos em lote descrevem o código imaginado, não o comportamento.
2. **Escreva um teste e uma linha `// falha se: …`** dizendo qual defeito ele pega. Valores esperados são literais (`toBe(3)`, `toEqual([1, 2, 3])`), nunca calculados pelo código que está sendo testado.
3. **Rode só esse arquivo e veja falhar.** Cole a saída. A falha tem de ser da asserção. Erro de import, de tipo ou de setup não conta como vermelho: corrija e rode de novo até a asserção falhar.
4. **Escreva o menor código que faz passar.** Neste passo o diff não toca em nenhum arquivo de teste.
5. **Rode o arquivo, depois o pacote.** Tudo verde.
6. **Confirme que o teste detecta.** Quebre de propósito a linha central da implementação, veja o teste falhar, desfaça. Se ele continuar verde, o teste não testa o que diz.
7. **Próxima fatia.** Refatoração é um passo separado, com tudo verde antes e depois.

Se no passo 4 o teste parecer errado: pare, explique por quê, corrija o teste como um passo próprio e volte ao passo 3. Nunca ajuste a asserção para combinar com o que o código devolveu.

Para um bug: o primeiro passo é um teste que reproduz o bug e falha. Só depois vem a correção.

## Desculpa e realidade

| Desculpa | Realidade |
| --- | --- |
| "É simples demais para testar primeiro." | Código simples quebra. O teste leva um minuto e fica. |
| "Escrevo o teste depois de ver funcionar." | Teste que nasce verde não prova nada: você nunca o viu pegar o defeito. |
| "O teste falhou, então estava vermelho." | Só vale se a falha foi da asserção. Erro de import não é vermelho. |
| "O teste está errado, vou ajustar para passar." | Mudar o teste e o código no mesmo passo esconde qual dos dois estava errado. |
| "Vou mockar o banco para ficar rápido." | Lock, constraint e isolamento só existem no banco real. É onde estão os defeitos deste produto. |
| "Já testei à mão." | Teste manual não roda de novo amanhã nem no CI. |
| "Aumento o timeout / repito até passar." | Isso esconde uma corrida real. Ache a condição que falta esperar. |
| "A cobertura já está alta." | Linha executada não é decisão verificada. Falta o caso proibido. |

## Que teste cabe

Na dúvida, integração de caso de uso.

| Tipo | Arquivo | Quando | Como |
| --- | --- | --- | --- |
| Unidade | `*.unit.test.ts`, ao lado do código | Função pura. Obrigatório para o módulo de políticas de acesso (`policy`, funções `canX`) e para a seleção de quem responde a uma menção | Tabela de casos com `it.each` e valores literais; sem banco, sem rede, sem simulação |
| Integração de caso de uso | `*.int.test.ts`, ao lado do código em `packages/domain` | Padrão para toda regra de negócio | `makeTestDeps()` + factories + Postgres e Redis reais; confere o resultado lendo pelo próprio domínio |
| Concorrência | `*.int.test.ts` | Lock, `seq`, idempotência, corrida entre duas operações | `Promise.all` com várias conexões; afirma invariante, não ordem |
| Rota | `*.routes.int.test.ts` em `apps/api` | Sessão, permissão, validação, formato de resposta e de erro | `createApp(deps).request(...)` contra o app real montado; resposta validada pelo schema de `packages/contracts` |
| SSE | `*.sse.int.test.ts` em `apps/api` | Retomada, evento ao vivo, encerramento, permissão | `app.request` + leitor de stream que para depois de N eventos; `Last-Event-ID` |
| Activity | `*.int.test.ts` em `apps/run-worker` | Efeito de uma activity | Chamar a função com `makeTestDeps()`; sem Temporal |
| Workflow | `*.wf.test.ts` em `apps/run-worker` | Ordem dos passos, nova tentativa, tempo limite, cancelamento, id repetido | Ambiente de teste do SDK do Temporal, worker real, activities falsas e tipadas |
| Replay | job do CI | Toda mudança em arquivo de workflow | Históricos gravados rodados contra o código atual |
| Adaptador | `*.adapter.int.test.ts` | A nossa tradução para o terceiro | Adaptador real com o terceiro simulado na borda de rede |
| Fim a fim | `e2e/*.spec.ts` | Poucas jornadas: de quatro a seis no primeiro épico | Playwright com dois contextos de navegador na mesma Room |

O que não fazer com cada um: unidade não toca banco; rota não repete a lógica já coberta no caso de uso; workflow não testa regra de negócio (ela fica na activity e no domínio); fim a fim não cobre combinações de permissão nem validação de formulário.

## Onde mora

```
tests/
  constants.ts            # número de workers, nomes dos bancos de teste
  global-setup.ts         # cria os bancos de teste a partir das migrations reais
  setup.integration.ts    # pool do worker, TRUNCATE e limpeza do Redis antes de cada teste
packages/domain/src/
  testing/
    deps.ts               # makeTestDeps()
    factories/            # uma factory por entidade; cenários nomeados
    fakes/                # FakeAgentRuntime, FakeIdentityProvider, FakeMailer…
  rooms/
    append-event.ts
    append-event.int.test.ts
  policy/
    can-post.ts
    can-post.unit.test.ts
e2e/                      # jornadas do Playwright
```

## Regras

- **Postgres e Redis são reais.** Sobem por `docker compose` na sua máquina e como service containers no CI. O esquema de teste é criado pelas migrations reais, porque um esquema criado de outro jeito não é o que vai para produção.
- **Um banco por worker do Vitest, `TRUNCATE` antes de cada teste.** Transação com rollback por teste não é usada: ela põe tudo numa conexão só, e um teste de lock passa sem nunca disputar o lock.
- **Redis com prefixo por worker em chaves e em canais.** Canal de Pub/Sub ignora o número do banco; sem prefixo, um worker recebe os eventos do vizinho.
- **Cada teste cria os seus dados, num workspace novo, por factory.** Nada de dado criado em `beforeAll`: ele some no `TRUNCATE` do segundo teste.
- **Todo comportamento com dados de um workspace tem um caso com dois workspaces**, provando que um não enxerga o outro. Todo comportamento com permissão tem o caso negado (sem sessão, sem papel, não membro). Suíte que só testa o usuário certo nunca viu o caminho proibido.
- **Confira pelo domínio, não por `select` direto.** Leia pelo caso de uso de leitura ou pela rota. Um `select` prova que a linha existe, não que quem deveria consegue lê-la, e quebra em toda refatoração.
- **Só se simula o que é de terceiros**, com um fake que implementa a nossa interface: `AgentRuntime`, identidade, email, provedor de modelos. Não use `vi.mock` em módulo do próprio repositório: o teste deixa de saber o que é real.
- **Concorrência afirma invariante.** "N escritas simultâneas resultam em `seq` de 1 a N sem repetição" vale em qualquer intercalação. "O primeiro a chegar tem `seq` 1" depende do agendador.
- **Quando a ordem importa, force-a com uma barreira observável** (o Postgres dizendo que há alguém esperando o lock, uma promessa controlada por um fake). Sem `sleep` e sem repetir até passar.
- **Tempo e ids vêm das dependências** (`deps.clock`, `deps.ids`). Sem `Date.now()` no código testado e sem timers falsos em teste de integração: eles param os timers do driver do banco e o teste trava.
- **Nome do teste é uma frase sobre o comportamento:** "membro removido não consegue postar".
- **Não existe `.skip`, `.only`, nova tentativa automática nem aumento de timeout para fazer passar.**

## Esqueletos (ilustrativos)

Banco por worker e limpeza:

```ts
// tests/setup.integration.ts — roda em cada worker
const poolId = Number(process.env.VITEST_POOL_ID);            // confira a base (0 ou 1) na versão instalada do Vitest
const dbName = workerDb(poolId);                              // "agora_test_w1"…
if (!dbName.includes("_test_")) throw new Error(`Recusando rodar fora de banco de teste: ${dbName}`);

export const pool = new pg.Pool({ connectionString: `${inject("dbUrlBase")}/${dbName}`, max: 10 });
export const redisPrefix = `t${poolId}:`;                     // usado em chaves e em canais

beforeEach(async () => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL lock_timeout = '2s'");           // transação esquecida vira erro, não travamento
    await c.query(`TRUNCATE ${await appTables(pool)} RESTART IDENTITY CASCADE`);
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  await deleteRedisKeys(redisPrefix);
});
afterAll(() => pool.end());
```

Concorrência do `appendEvent`:

```ts
// packages/domain/src/rooms/append-event.int.test.ts
// falha se: duas escritas simultâneas receberem o mesmo seq ou deixarem buraco
it("40 escritas simultâneas na mesma Room resultam em seq de 1 a 40", async () => {
  const deps = makeTestDeps();
  const { auth, room } = await scenario.room(deps);

  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      appendEvent(deps, auth, { roomId: room.id, eventId: `evt_${i}`, type: "message.posted", payload: { text: `m${i}` } })),
  );

  expect(results.filter((r) => !r.ok)).toEqual([]);
  const seqs = (await listEvents(deps, auth, { roomId: room.id })).map((e) => e.seq);
  expect(seqs).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
});
// Casos irmãos: mesmo event_id enviado por 10 chamadores (um evento, mesmo seq para todos);
// duas Rooms em paralelo (sequências independentes).
```

Rota com permissão e isolamento:

```ts
// apps/api/src/rooms/rooms.routes.int.test.ts
it("membro posta e recebe 201 com o seq", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);                                  // app real: middleware, validação e erros de verdade
  const { room, alice } = await scenario.room(deps, { members: ["alice"] });

  const res = await app.request(`/rooms/${room.id}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", ...deps.identity.sessionFor(alice) },
    body: JSON.stringify({ eventId: "evt_1", text: "oi" }),
  });

  const body = await expectJson(res, 201, MessageResponse);    // valida contra o schema de packages/contracts
  expect(body.seq).toBe(1);
});

it("pessoa de outro workspace recebe 404 para a mesma Room", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { room } = await scenario.room(deps);
  const { owner: outsider } = await scenario.workspace(deps);  // segundo workspace

  const res = await app.request(`/rooms/${room.id}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", ...deps.identity.sessionFor(outsider) },
    body: JSON.stringify({ eventId: "evt_2", text: "oi" }),
  });

  expect(res.status).toBe(404);                                // a mesma resposta de uma Room que não existe
  expect(await listEvents(deps, authOf(room), { roomId: room.id })).toEqual([]);
});
```

Fake de `AgentRuntime`:

```ts
// packages/domain/src/testing/fakes/agent-runtime.ts
export class FakeAgentRuntime implements AgentRuntime {
  readonly calls: RunInput[] = [];                              // estado observável próprio
  private script: Array<RunOutput | Error | Promise<RunOutput>> = [];

  willReturn(out: RunOutput) { this.script.push(out); return this; }
  willFail(err: Error) { this.script.push(err); return this; }
  willWaitFor(p: Promise<RunOutput>) { this.script.push(p); return this; }  // demora controlada pelo teste

  async run(input: RunInput): Promise<RunOutput> {
    this.calls.push(input);
    const next = this.script.shift();
    if (next === undefined) throw new Error("FakeAgentRuntime: chamada sem roteiro"); // falha alto
    if (next instanceof Error) throw next;
    return next;
  }
}
```

Um fake presta quando implementa a interface inteira, guarda o que recebeu em vez de exigir `toHaveBeenCalledWith`, e falha alto numa chamada que o teste não previu.

## Armadilhas

- 2026-10-10 — Teste "concorrente" escrito com `for … await` → é sequencial, nunca disputa o lock → conte as conexões em uso durante o teste ou remova o lock e veja se falha.
- 2026-10-10 — `Promise.allSettled` sem olhar os rejeitados → o erro de constraint some e o teste passa → use `Promise.all` ou afirme que a lista de rejeitados é vazia.
- 2026-10-10 — Asserção por contagem global (`count(*)` da tabela) → passa sozinho e falha em paralelo → conte dentro do workspace ou da Room do teste.
- 2026-10-10 — `VITEST_POOL_ID` usado com a base errada → o worker aponta para um banco que não existe ou para o do vizinho → imprima o nome do banco no setup uma vez e confira.
- 2026-10-10 — Variável definida no `global-setup.ts` e lida no teste → são processos diferentes, chega `undefined` → passe pelo `provide`/`inject` do Vitest.
- 2026-10-10 — Conexão aberta no banco modelo durante `CREATE DATABASE … TEMPLATE` → a cópia falha → quem aplica as migrations fecha a própria conexão antes.
- 2026-10-10 — Teste de rota que injeta a sessão direto no contexto → o middleware de autenticação nunca roda → a sessão entra pelo fake de identidade, pelos cabeçalhos.
- 2026-10-10 — Ler um stream SSE até o fim → SSE não acaba, o teste trava até o timeout → leia N eventos, cancele o leitor e confira que a assinatura foi encerrada.
- 2026-10-10 — Erro lançado dentro do stream SSE do Hono → não passa pelo tratador de erros do app → teste o caso de erro dentro do stream de forma explícita.
- 2026-10-10 — Workflow testado como função comum, com o Temporal simulado → `Date.now()` e import proibido passam → use o ambiente de teste do SDK.
- 2026-10-10 — Activities falsas sem tipo → o workflow chama com argumentos que a activity real recusaria → declare o objeto com o tipo das activities reais.
- 2026-10-10 — Id de workflow determinístico tratado como garantia de execução única → a política padrão do Temporal permite rodar de novo um id já concluído → teste o início duplicado.
- 2026-10-10 — Os dois "usuários" do Playwright no mesmo contexto → dividem o cookie, o teste prova que uma pessoa vê a própria mensagem → um `browser.newContext()` por pessoa.
- 2026-10-10 — Contrato testado só pelo cliente tipado → o mesmo tipo errado dos dois lados concorda consigo → valide a resposta com o schema Zod no teste.
- 2026-10-10 — Glob de testes errado com "passar sem testes" ligado → CI verde com zero testes → confira o número de testes executados na saída.

## Verificação

Os scripts são definidos no `package.json` da raiz; confira os nomes exatos lá antes de rodar.

```bash
docker compose up -d postgres redis      # uma vez; o setup falha com esta instrução se faltar
pnpm vitest run caminho/do/arquivo.test.ts   # durante o ciclo: só o arquivo da fatia
pnpm test                                # antes de encerrar: tudo
pnpm typecheck && pnpm biome ci .        # antes de encerrar
```

Esperado: zero falhas, zero testes pulados, e o número de testes executados maior que antes. Só encerre quando passar. Se houver falha que já existia antes da sua mudança, relate pelo nome do teste em vez de ignorar ou "consertar" fora do escopo.

## Checklist

- [ ] Vi cada teste novo falhar pela asserção antes de implementar, e colei a saída.
- [ ] O passo que fez passar não alterou nenhum teste.
- [ ] Os valores esperados são literais.
- [ ] Quebrei a implementação de propósito e o teste detectou.
- [ ] Há o caso negado (sem sessão, sem papel, não membro) e o caso com dois workspaces.
- [ ] Políticas de acesso e seleção de menção têm teste de unidade em tabela.
- [ ] O que envolve lock, `seq` ou idempotência tem teste de concorrência que afirma invariante.
- [ ] Nenhum `vi.mock` de módulo próprio, `sleep`, `.skip`, `.only`, nova tentativa ou timeout aumentado.
- [ ] Resposta e erro de rota validados contra o schema de `packages/contracts`.
- [ ] Mudança em workflow passou no replay.
- [ ] Suíte inteira, tipos e Biome verdes; falhas que já existiam foram relatadas.

## Decisões que podem mudar

Estas escolhas foram tomadas para começar e serão revistas com o uso. Se uma delas atrapalhar, diga em vez de contornar.

- `docker compose` local e service containers no CI, em vez de contêineres criados pelo próprio teste.
- Um banco por worker com `TRUNCATE`, sem modo de transação com rollback.
- Unidade obrigatória só para políticas de acesso e seleção de menção.
- De quatro a seis jornadas fim a fim no primeiro épico.
- Sem meta global de cobertura; o que se cobra é o caso negado e a detecção.

## Referências

- `references/esqueletos.md` — leia ao criar o setup global do banco de teste, um teste de SSE, de workflow do Temporal, de corrida com ordem forçada ou uma jornada do Playwright.
- Ideias de ciclo e de anti-padrões adaptadas de `mattpocock/skills` (`tdd`) e `obra/superpowers` (`test-driven-development`), ambas MIT, lidas em 2026-10-10 e reconciliadas com as regras acima (aqui a conferência é pelo domínio, não por `select`).
- Vitest: https://vitest.dev · Hono testing: https://hono.dev/docs/guides/testing · Temporal testing (TypeScript): https://docs.temporal.io/develop/typescript/testing-suite · Playwright: https://playwright.dev
