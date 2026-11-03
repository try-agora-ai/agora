# Ágora

Workspace colaborativo em que pessoas e agents de IA trabalham juntos em Rooms.

O repositório está no início: por enquanto ele é o esqueleto em que o produto será construído. A web e a API sobem com um comando, a API fala com o Postgres e com o Valkey, e todo pull request passa por lint, tipos, testes e build. O trabalho é organizado em Milestones (entregas apresentáveis), épicos (etapas demonstráveis) e issues, todos no GitHub.

## Como rodar

Você precisa de [Node.js 24](https://nodejs.org) (a versão está em `.nvmrc`), que roda tudo; do [Bun](https://bun.com) na versão de `packageManager` do `package.json`, que instala as dependências e faz o bundle da API (ADR-0019); e de Docker com `docker compose`. Em outra versão do Node, `bun run verify` e `bun run dev` param logo no início com um aviso. Os scripts do `package.json` rodam sempre com `bun run <script>`: `bun test` e `bun build` são ferramentas do próprio Bun, não os nossos scripts.

```bash
bun install
bun run dev
```

O `bun run dev` faz tudo, nesta ordem:

1. cria o `.env` a partir do `.env.example`, se ele não existir (e acrescenta as variáveis que faltarem num `.env` que já existe, sem mexer nas outras);
2. sobe Postgres, Valkey e o servidor de desenvolvimento do Temporal com `docker compose` e espera os três ficarem prontos (a interface do Temporal fica em `http://localhost:8233`);
3. aplica as migrations no banco da API;
4. sobe a API em `http://localhost:3000` e a web em `http://localhost:5173`, as duas recarregando a cada mudança, e o run worker, que executa os runs dos agents. O worker não recarrega sozinho (o SDK do Temporal cai com `node --watch`): depois de mudar o código dele, reinicie o `bun run dev`. Sem uma `OPENAI_API_KEY` de verdade no `.env`, todo run termina com erro na chamada ao modelo.

Abra `http://localhost:5173`: sem sessão aparece a página de entrada, com Google e Microsoft; depois do login, a criação do workspace no primeiro acesso ou a página inicial do workspace. Com os valores `set-me` do `.env.example` os botões levam à página de erro do provedor; para entrar de verdade, cadastre os clientes OAuth (veja "Configuração"). Para conferir a API direto: `curl -i http://localhost:3000/health`.

### Com a Library: `bun run dev:library`

O `bun run dev` não sobe a Library, e sem ela "New collection" e o envio de arquivo dizem "The Library is unavailable right now." (#652). Para trabalhar com Collections, arquivos, Connections e agents com dados:

```bash
bun run dev:library
```

Ele faz o mesmo que o `bun run dev` e, além disso:

1. sobe o Qdrant e o servidor S3 com `docker compose`;
2. constrói o Core e o cofre (Connection Credentials), que são Rust, a partir dos Dockerfiles deles, e os sobe como containers do perfil `library` do `compose.yaml`, em `http://localhost:3100` e `http://localhost:3200`. Não precisa de Rust instalado. A primeira construção leva alguns minutos; as seguintes usam o cache do Docker. Cada um aplica as próprias migrations ao subir;
3. sobe os Connectors do código-fonte, em `http://localhost:3300`, ao lado da API, da web e do run worker.

As variáveis vêm do `.env`, como as dos outros serviços. O `.env.example` já traz o que a Library precisa para rodar na máquina, com o embedder falso do Core (`CORE_EMBEDDER=fake`), que não precisa de chave. Conectar o Notion ou o Drive pede os clientes OAuth do cofre (`CREDENTIALS_NOTION_*`, `CREDENTIALS_GOOGLE_*`); o envio de arquivo funciona sem eles. Para conferir: entre como Owner, abra Library → Connections → Files e envie um `.md`. Ele aparece como "Queued" e, em segundos, como "Indexed".

`Ctrl+C` encerra a API, a web, o run worker e os Connectors. O Core e o cofre continuam no ar, como Postgres e Valkey. `docker compose --profile library stop core credentials` para os dois.

### Entrar sem OAuth, só na sua máquina

Para ver as telas sem cadastrar clientes OAuth, suba assim:

```bash
NODE_ENV=development DEV_SIGN_IN=true bun run dev
```

Além dos passos acima, o comando grava os dados de exemplo (`bun run db:seed`; rodar de novo completa o que uma execução interrompida deixou e não duplica nada): dois workspaces, Acme e Globex, cada um com uma Owner ou um Owner e um member, e Rooms com mensagens. A página de entrada ganha "Sign in as…" com essas pessoas; um clique entra como ela e leva à página inicial do workspace dela. Entrar como Ana (Acme) e abrir o endereço de uma Room de Globex responde "Room not found": é o isolamento entre workspaces. A API loga um aviso ao subir assim, e recusa subir com `DEV_SIGN_IN=true` em qualquer `NODE_ENV` que não seja `development` ([ADR-0027](docs/adr/0027-entrada-sem-provedor-so-em-desenvolvimento.md)).

`Ctrl+C` encerra a API, a web e o run worker, e `kill` no `bun run dev` também: nenhum fica para trás segurando a porta. Se um deles cai, os outros são encerrados e o comando sai com erro. Postgres, Valkey e Temporal continuam no ar; `bun run infra:down` derruba todos.

Ao receber `SIGTERM` ou `SIGINT`, a API para de aceitar conexões, fecha as ociosas e deixa os requests em andamento terminarem antes de fechar Postgres e Valkey. `SHUTDOWN_TIMEOUT_MS` define um único prazo para toda essa sequência (padrão: 10.000 ms; inteiro de 1 a 2.147.483.647). Encerramento limpo sai com código 0; falha ou prazo esgotado sai com código 1. No prazo esgotado, o log registra o limite e o número de conexões HTTP ainda abertas. Sinais repetidos mantêm o primeiro prazo.

O servidor de chave-valor é o [Valkey](https://valkey.io), que fala o mesmo protocolo do Redis ([ADR-0017](docs/adr/0017-valkey-no-lugar-do-redis.md)). A biblioteca de conexão continua sendo `@redis/client`, e por enquanto o serviço do `compose.yaml`, as variáveis (`REDIS_URL`, `REDIS_PORT`, `TEST_REDIS_URL`), os arquivos e a resposta de `/health` ainda dizem "Redis": a renomeação vem num pull request próprio. Onde este documento diz Redis, o servidor é o Valkey.

Se alguma porta já estiver ocupada na sua máquina, troque-a no `.env` (`POSTGRES_PORT`, `REDIS_PORT`, `TEMPORAL_PORT`, `TEMPORAL_UI_PORT`, `PORT`, `WEB_PORT`) e ajuste os endereços que a usam no mesmo arquivo.

Num git worktree, rode `bun run worktree:env` antes do `bun run dev`: ele escolhe portas livres para a API e a web e aponta o worktree para o Postgres e o Valkey do checkout principal. Para um Postgres e um Valkey só do worktree, use `bun run worktree:env --own-infra`. As regras estão em [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

Para medir a web com as metas do épico #449: `bun run measure:web` (Node 24, Linux com `taskset` e Chromium do Playwright instalado por `bunx playwright install chromium`). Faz um build de produção temporário, simula só a API na borda de rede, mede cinco execuções por perfil e limpa navegador, porta e build, inclusive com Ctrl+C. Não precisa de Postgres, Valkey nem API real e não roda no `verify`. Veja o [método e os limites](docs/MEASURE-WEB.md); `--profile mobile` ou `--profile desktop` isola uma passada, e `--plain` reproduz a auditoria sem compressão.

## Demonstração do épico Room viva

Este roteiro mostra a primeira etapa do produto funcionando de ponta a ponta: duas pessoas conversam numa Room, chamam o agent Atlas, o serviço que executa o agent é reiniciado no meio de uma resposta e o Owner do workspace lê a Room sem ser membro. Leva uns 15 minutos. Tudo roda na sua máquina, com dados fictícios, e nenhum modelo de verdade é chamado. O mesmo roteiro roda sozinho no teste `bun run test:e2e` (`e2e/room-viva.spec.ts`).

### Pré-requisitos

- O que "Como rodar" pede: Node.js 24, o Bun do `package.json` e Docker com `docker compose`.
- Um navegador com uma janela anônima, ou dois navegadores diferentes (Chrome e Firefox, por exemplo): cada pessoa precisa de uma sessão própria, e duas abas da mesma janela dividem a sessão.
- Três terminais abertos na pasta do repositório.
- Nenhuma chave de modelo. O roteiro usa um provedor de modelos simulado (`bun run demo:model`), que responde sempre o mesmo resumo depois de 15 segundos. Para usar a OpenAI de verdade, ponha uma `OPENAI_API_KEY` no `.env` e pule o terminal 2; a resposta do agent muda e chega mais rápido, e aí reinicie o worker logo depois de enviar a mensagem do passo 5.

### Preparação

1. **Terminal 1**, a API, a web, o banco e o Temporal, sem o run worker:

   ```bash
   bun install
   NODE_ENV=development DEV_SIGN_IN=true DEV_RUN_WORKER=false bun run dev
   ```

   Espere as linhas da API e da web pararem de aparecer. O comando também grava os dados de exemplo de "Entrar sem OAuth" (Acme e Globex).

2. **Terminal 2**, o provedor de modelos simulado: `bun run demo:model`. Ele mostra `demo model: listening on http://127.0.0.1:4010/v1`. Se a porta 4010 estiver ocupada, use outra com `DEMO_MODEL_PORT=4011 bun run demo:model` e troque o endereço no passo seguinte.

3. **Terminal 3**, os dados da demonstração e depois o run worker:

   ```bash
   DEV_SIGN_IN=true bun run demo:seed
   OPENAI_BASE_URL=http://127.0.0.1:4010/v1 bun run --cwd apps/run-worker dev
   ```

   O `demo:seed` termina com a linha `demo data in place`. Ele cria o workspace Northwind com três pessoas, Helena Prado (Owner), Igor Santos e Julia Reis, o agent Atlas e a Room "Launch planning" com quatro mensagens. Rodar de novo não duplica nada nem falha. O worker está pronto quando escreve `run worker started`.

4. Abra `http://localhost:5173` (ou a porta de `WEB_PORT` no `.env`) num navegador e na janela anônima. A página de entrada mostra a seção "Sign in as…" com todas as pessoas de exemplo.

### Os sete passos

1. **Duas pessoas entram no mesmo workspace.** No navegador A, clique em "Igor Santos"; no B, em "Julia Reis". As duas caem em Work, com "Northwind" no topo da barra lateral e a Room "Launch planning" na lista.
2. **Igor cria uma Room e adiciona Julia e o Atlas.** No A, clique em "New room", dê o nome "Launch day" e clique em "Create room". A Room abre vazia, com "This is the start of Launch day". Clique em "Add people", marque Julia Reis e clique em "Add 1 member"; depois em "Add agent", marque Atlas e clique em "Add 1 agent". A conversa mostra "Igor Santos added Julia Reis" e "Igor Santos added Atlas". No B, a Room "Launch day" entra na lista quando Julia volta à janela (ou em até 30 segundos); abra-a.
3. **As duas trocam mensagens.** Comece a escrever no A sem enviar: acima da caixa de texto do B aparece "Igor Santos is typing…". Envie, responda pelo B e mande mais uma pelo A. As duas janelas mostram as mesmas mensagens na mesma ordem.
4. **Igor chama o Atlas.** No A, escreva `@Atl`, escolha "Atlas" na lista que abre e complete: `@Atlas resuma o que combinamos`. Envie. Nas duas janelas aparece "Atlas is writing…"; uns 15 segundos depois a resposta entra inteira, de uma vez ("Here is what you agreed on: …"), e a linha some.
5. **O run worker é reiniciado no meio de uma resposta.** No A, envie `@Atlas liste os próximos passos`. Assim que aparecer "Atlas is writing…", vá ao terminal 3, aperte `Ctrl+C` e, com o worker encerrado (`run worker stopped`), rode de novo `OPENAI_BASE_URL=http://127.0.0.1:4010/v1 bun run --cwd apps/run-worker dev`. A linha "Atlas is writing…" pode sumir enquanto o worker está parado. Uns 15 segundos depois de `run worker started`, a resposta chega nas duas janelas, uma vez só: a Room tem duas respostas do Atlas, não três.
6. **Julia fecha e reabre o navegador.** Feche o navegador B inteiro (ou a janela anônima). No A, envie duas mensagens. Reabra o B, entre de novo como Julia Reis se pedir, e abra "Launch day": estão lá as duas mensagens que ela perdeu, na ordem, nenhuma repetida.
7. **O Owner lê a Room sem ser membro.** Num terceiro navegador, ou depois de sair (menu com o nome da pessoa, embaixo à esquerda), entre como "Helena Prado". Em "Manage", abra "All rooms" e clique em "Launch day": a conversa inteira aparece, com a faixa "Read-only" e "You're reading as a workspace Owner". Volte a "All rooms" e abra a aba "Access log": há uma linha com Helena Prado, Launch day e a data e a hora da abertura. Em "Runs", os dois runs do Atlas nos passos 4 e 5 aparecem como "Done", com duração e custo estimado.

### Depois dos sete passos

- **Provedor fora do ar.** Pare o terminal 2 (`Ctrl+C`) e mencione o Atlas de novo. Depois de algumas tentativas (uns 15 segundos), a Room mostra "Atlas couldn't respond", com "Try again" e "Dismiss", e a conversa segue normalmente. Não aparece uma mensagem do agent nem o motivo técnico: é uma linha de estado, e nada é postado; o motivo fica para o Owner, em "Runs" (ADR-0036, ADR-0040). Suba o `demo:model` de novo e clique em "Try again": a linha some, aparece "Atlas is writing…" e, uns 15 segundos depois, a resposta entra uma vez só.
- **Pessoa de fora do workspace.** Copie o endereço da Room "Launch day", saia e entre como "Carla Dias" (workspace Globex). Abrir o endereço mostra "Room not found".
- **O trace do reinício.** O worker só manda traces com as variáveis `OTEL_*`; sem elas, nada sai da máquina. Para ver o passo 5 no Grafana Cloud, suba o worker do terminal 3 (as duas vezes) com as mesmas `OTEL_EXPORTER_OTLP_ENDPOINT` e `OTEL_EXPORTER_OTLP_HEADERS` do `run-worker` do staging ([`docs/staging.md`](docs/staging.md)) e `OTEL_RESOURCE_ATTRIBUTES=deployment.environment=demo`, para separar dos traces do staging. No Grafana, em Explore, escolha o Tempo (`grafanacloud-traces`) e busque `{ resource.service.name = "agora-run-worker" && name = "RunActivity:generateReply" }`. O trace do run do passo 5 tem dois spans `RunActivity:generateReply` com o mesmo `agora.run.id`: o primeiro, interrompido no reinício, e o segundo, que termina com a resposta.
- **Encerrar.** `Ctrl+C` nos três terminais. Postgres, Valkey e Temporal continuam no ar; os dados ficam no volume do Postgres, e o `demo:seed` pode rodar de novo da próxima vez. Para derrubá-los, depende de onde você está:
  - **No checkout principal, ou num git worktree com infraestrutura própria** (`bun run worktree:env --own-infra`): `bun run infra:down`. No worktree, `bun run worktree:remove-infra` apaga também os containers e o volume dele.
  - **Num git worktree com a infraestrutura compartilhada** (o padrão do `bun run worktree:env`): não rode `bun run infra:down`. O `.env` desse worktree aponta para o `compose.yaml` do checkout principal, e o comando derrubaria os containers que o checkout principal e os outros worktrees usam ([`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)). Quem derruba é quem trabalha no checkout principal.

## Dados da demonstração da Library

1. Suba o Ágora com a Library: `NODE_ENV=development DEV_SIGN_IN=true bun run dev:library` ("Com a Library", acima), no lugar do terminal 1 da preparação acima.
2. No lugar do `demo:seed` do terminal 3, grave os dados com `DEV_SIGN_IN=true bun run demo:seed:library`, que termina com a linha `library demo data in place`; rodar de novo não duplica nada nem falha.
3. Ele grava os dados do `demo:seed` e a Room "Handbook questions", de Julia Reis, com Igor Santos e o Atlas; o resto do roteiro (conectar o Notion e o Drive, a Collection, o acesso de Julia e de Igor e o vínculo à Room) é feito na tela, como pede a #262. O seed não cria a Collection nem concede acesso: o vínculo só é aceito quando todos os membros da Room acessam a Collection (#301), e com o acesso só de Julia ele é recusado, porque Igor não a lê.

## Dados da demonstração das permissões

A demonstração do épico Permissões e gate (#313) roda onde rodou a da Library, depois do roteiro dela. No lugar do `demo:seed:library`, grave os dados com `DEV_SIGN_IN=true bun run demo:seed:permissions`, que termina com a linha `permissions demo data in place`; rodar de novo não duplica nada nem falha. Ele grava os dados do `demo:seed:library`, Bruno Martins no workspace Northwind e a Room "Sales desk", de Julia Reis, com Bruno, Helena Prado e o Atlas. As Collections, os acessos, o vínculo à Room e o acesso retirado são feitos na tela, como na jornada `e2e/permissoes-e-gate.spec.ts`, que percorre os seis passos (#312).

## Como testar

Os testes de integração usam Postgres e Valkey de verdade, os mesmos do `docker compose`. Um teste (`packages/domain/src/platform/redis.int.test.ts`) falha se o `TEST_REDIS_URL` apontar para um Redis. O setup cria um banco de teste por worker do Vitest a partir das migrations reais; o banco de desenvolvimento não é tocado. Os nomes dos bancos e o prefixo das chaves levam um id da execução, e cada execução apaga os seus bancos no fim: dois worktrees podem rodar a suíte ao mesmo tempo no mesmo Postgres e no mesmo Valkey. Os bancos de uma execução interrompida são apagados pela próxima do mesmo pacote.

```bash
bun run infra:up                                  # uma vez
bun run --filter @agora/api test src/routes/health.routes.int.test.ts   # um arquivo
bun run --filter @agora/api test                  # um pacote
bun run verify:changed                            # antes do PR: checks estáticos, typecheck de tudo e testes/passos afetados pelo diff
bun run verify                                    # CI completo no commit final: lint, fronteiras, código morto, padrões, glossário, skills, tipos, testes e build
bun run ci:local <PR>                             # CI local de um PR no commit exato: publica o status local-ci (docs/DEVELOPMENT.md)
bun run publish:pr <branch> <descrição>           # caminho único de publicar: merge da development, CI local, PR, merge e limpeza
bun run ci:nightly                                # a rodada noturna, agora: suíte inteira e e2e na development
./scripts/smoke-images.sh                      # constrói as imagens e confere que sobem
```

O `verify` roda os checks independentes e o typecheck em paralelo: metade dos núcleos disponíveis, arredondada para baixo, no mínimo um, ajustável por `VERIFY_CONCURRENCY=2 bun run verify`. Depois dos testes de scripts, os testes dos workspaces rodam em série por padrão para evitar timeouts com a máquina compartilhada sob carga; use `VERIFY_TEST_CONCURRENCY=2 bun run verify` para aumentar somente esse limite. As duas variáveis aceitam inteiros positivos. Os limites contam processos de passos; cada ferramenta mantém seus workers internos. Build e bundle esperam os testes. Cada passo mostra sua saída em um bloco e termina com `ok` ou `FAIL`, nome e duração em segundos; uma fase com falha impede as seguintes, após esperar todos os passos já iniciados da fase.

| Comando | O que faz |
| --- | --- |
| `bun run test:mutation:changed` | Testa mutações só nas linhas alteradas de fontes TypeScript contra `origin/development`; imprime arquivo, linha, resultado e seleção de testes, e falha com sobreviventes, sem cobertura, sem testes ou após 600 s. Usa testes alterados no pacote, ou os relacionados se não houver; roda no `verify` e no CI local. `--base <ref>` muda a comparação e `--timeout-ms <n>` encurta o prazo. Restaura as fontes ao terminar; não edite o worktree durante a execução. [Decisão e limites](docs/adr/0075-diff-mutation-testing.md). |
| `bun run lint` | Biome: lint e formatação, sem alterar arquivos; aviso também falha. `bun run format` corrige. |
| `bun run check:bundle` | Faz um build novo de produção da web e recusa carga inicial acima de 180 KB gzip, chunk acima de 500 KB minificados ou 180 KB gzip e React de desenvolvimento. Mostra o relatório de chunks; se exceder o teto, divida por rota e mova imports pesados para lazy. Os tetos estão em `apps/web/bundle-budget.json` (ADR-0074); `bun run check:bundle <diretório>` confere um build existente com `.vite/manifest.json`. Roda no `verify` e no CI. |
| `bun run check:deps` | Confere as dependências de cada pacote contra as fronteiras da arquitetura e se toda versão está no catálogo (`workspaces.catalog` do `package.json`), sempre como intervalo de versão (também em `overrides` e `resolutions`), e se nenhuma dependência pode rodar script de instalação (`trustedDependencies` vazio). |
| `bun run check:boundaries` | Confere que nenhum arquivo importa outro pacote por caminho relativo, a fronteira entre módulos de `packages/domain` e que um módulo importa, fora de `modules/`, só `platform/`, `ports/` e `deps.ts`. |
| `bun run check:unused` | knip: arquivos, exports e dependências sem uso. |
| `bun run check:patterns` | Acusa teste desligado (`it.todo`, `skipIf`, `runIf`, `fails`) e `catch` cujo corpo é só um comentário. |
| `bun run check:node` | Confere se o Node em uso é o do `.nvmrc`. Roda no começo do `bun run verify` e do `bun run dev`. |
| `bun run check:glossary` | Procura sinônimos que o glossário manda não usar e falha se achar algum. |
| `bun run check:skills` | Confere as skills de `.agents/skills/`: caractere Unicode invisível e byte NUL fora de imagem em todas; nas do Ágora, também comando executado ao carregar e versão móvel em `allowed-tools`. |
| `bun run check:agents` | Confere se o `AGENTS.md` da raiz cabe no limite de 100 linhas e 1.500 palavras. |
| `bun run check:tokens` | Até o check de paridade com o protótipo (#414, ADR-0065), confere se os tokens e as fontes de `apps/web/src/index.css` são as variáveis da biblioteca do pen.dev (`design/spike-pen/agora.lib.pen`), nos dois sentidos, inclusive a escala tipográfica, se o CSS tem um bloco só de valores e se algum componente da web (fora de `components/ui`) usa tamanho ou altura de linha literal (`text-[13px]`, `leading-[18px]`). |
| `bun run check:docs` | Confere os ponteiros de todo `AGENTS.md`, de `docs/` e das skills do Ágora (link relativo, `bun run <script>`, skill e ADR citados) e se o mapa de `docs/README.md`, o índice dos ADRs e o catálogo das skills batem com as pastas. |
| `bun run check:pr <arquivo>` | Confere, antes de abrir um pull request, a origem e o destino das branches, a descrição (modelo, `Testes alterados:`, `Dependência nova:`) e os commits, contra a `origin/development` (`--base origin/main` para uma promoção). |
| `bun run branches:prune` | Apaga as branches locais já mescladas em `development` e os worktrees cuja branch não existe mais no remoto. Nunca toca em `development` nem na `main`. `--dry-run` só mostra. |
| `bun run arch:validate` | Valida o modelo de arquitetura em LikeC4 (baixa o LikeC4 com `npx`). |
| `bun run core:schemas` | Gera de novo o JSON Schema do contrato do Core e, dele, o Zod de `packages/contracts/src/core.generated.ts`. Precisa do `cargo` (ou de `CARGO=<programa>` que faça o papel dele). |
| `bun run check:core-schemas` | Falha quando `rust/crates/core/src/contract.rs` ou `ids.rs` mudaram depois da última geração, ou quando o Zod gerado foi editado. Não precisa de Rust. |
| `bun run check:dust` | Confere o aviso de copyright e o commit de origem nos arquivos derivados da Dust, listados em `rust/dust-derived.txt` (Rust) e em `dust-derived.txt` (TypeScript), e o `LICENSE-DUST` de cada crate ou pacote. |
| `bun run test:scripts` | Testes dos scripts de `scripts/` e das peças de `e2e/support/` (o provedor de modelos simulado, o OAuth simulado e o controle dos processos), em `node:test`. |
| `bun run test:e2e` | As jornadas de ponta a ponta no navegador (`e2e/`, Playwright): os sete passos da demonstração, o provedor de modelos fora do ar, a pessoa de fora do workspace e os seis passos da demonstração da Library (#261), com a recusa do vínculo enquanto um membro da Room não acessa a Collection (#301), e os seis passos da demonstração das permissões (#312), que continua do estado deixado pela da Library, com o classificador respondido pelo mesmo provedor simulado. Sobe tudo sozinho, em bancos próprios, com o Temporal de teste, o run worker, o Core, o cofre e os Connectors de verdade, e o OAuth, o Notion e o Drive simulados (ADR-0041), e derruba no fim; precisa de `bun run infra:up`, do Docker (constrói o Core e o cofre e sobe um Qdrant e um S3 do próprio teste) e, uma vez por máquina, do navegador: `npx playwright install --only-shell chromium`. Leva cerca de três minutos (a primeira vez, mais o build do Core e do cofre) e fica fora do `bun run verify`. |
| `bun run demo:seed` | Grava os dados fictícios da demonstração (workspace Northwind, três pessoas, o agent Atlas e uma Room com mensagens). Pede `DEV_SIGN_IN=true` e `NODE_ENV=development`; rodar de novo não muda nada. |
| `bun run demo:seed:library` | Grava os dados do `demo:seed` e a Room "Handbook questions" da demonstração da Library (#262), de Julia Reis, com Igor Santos e o Atlas. Pede `DEV_SIGN_IN=true` e `NODE_ENV=development`; rodar de novo não muda nada. |
| `bun run demo:seed:permissions` | Grava os dados do `demo:seed:library`, Bruno Martins e a Room "Sales desk" da demonstração das permissões (#313), de Julia Reis, com Bruno, Helena Prado e o Atlas. Pede `DEV_SIGN_IN=true` e `NODE_ENV=development`; rodar de novo não muda nada. |
| `bun run demo:seed:actions` | Grava os dados do `demo:seed`, Ana Souza e Bruno Martins, a Collection vazia Delivery com acesso para ambos e a Room "Action desk", de Ana, com Bruno, Atlas, Analista e Redator (#393). O Owner fica como leitor. A Tool é criada pela jornada. Pede `DEV_SIGN_IN=true` e `NODE_ENV=development`; rodar de novo não muda nada. |
| `bun run demo:model` | Provedor de modelos simulado da demonstração, que fala a API da OpenAI e responde sempre o mesmo texto depois de `DEMO_MODEL_DELAY_MS`. |
| `node scripts/figma-comments.mjs list <file-key> <section.json>` | Lista, em JSON, os threads abertos de comentário do Figma na seção descrita pelo recorte, com as respostas. Lê o token de `~/.config/agora/figma-token` (ou do arquivo em `FIGMA_TOKEN_FILE`) e nunca o imprime. Como montar o recorte está em [`docs/DESIGN.md`](docs/DESIGN.md). |
| `node scripts/figma-comments.mjs reply <file-key> <section.json> <root-comment-id> <message.txt>` | Responde a um thread aberto da mesma seção com o texto do arquivo. Recusa comentário de outra seção, resposta, thread resolvido e texto vazio, e nunca repete um POST que falhou. |
| `bun run typecheck` | `tsc --noEmit` em todos os pacotes. A web compila contra o tipo das rotas da API. |
| `bun run test` | `bun run test:scripts` e depois o Vitest em todos os pacotes, um por vez. |
| `bun run build` | Bundle da API (`apps/api/dist`), do run worker com os workflows pré-empacotados (`apps/run-worker/dist`) e build da web (`apps/web/dist`). |
| `bun run db:generate` | Gera o SQL de uma migration a partir do esquema Drizzle. |
| `bun run db:migrate` | Aplica as migrations pendentes no banco da API. |
| `bun run --filter @agora/api reconcile:room-access` | Suspende, em todo workspace, o membro ativo de uma Room a quem falta acesso a uma Collection do requisito de entrada dela, com `member.suspended` gravado pelo sistema: arruma os dados de antes da suspensão (#304, ADR-0054). Lê a configuração da API (`.env`); termina com a linha `room access reconciliation finished` e quantos suspendeu. Rodar de novo não suspende ninguém. |

O CI (`.github/workflows/ci.yml`) roda em todo pull request e em todo push em `development` e na `main`, em cinco jobs, com os nomes em inglês que aparecem na tela do pull request: "Lint, types, tests and build", com os passos de `bun run verify` e Postgres e Valkey como service containers; "End-to-end journeys", que roda `bun run test:e2e` no Chromium e guarda os traces de uma jornada que falhou; "Architecture model", que valida o modelo de arquitetura; "Rust (fmt, clippy and tests)", com `cargo fmt --check`, `clippy` sem avisos, `cargo test` contra Postgres e Qdrant reais e o aviso de copyright da Dust; e "Container images", que constrói as imagens de `api`, `web`, `run-worker` e `core` e confere que elas sobem. Um segundo workflow (`.github/workflows/pr-format.yml`, "Pull request format") confere a origem e o destino do pull request, a descrição, a proteção dos testes, as dependências novas e o formato dos commits; as regras estão em `docs/README.md`. Um terceiro (`.github/workflows/stale-branches.yml`, "Stale branches report") roda toda semana e relata numa issue as branches paradas, sem apagar nada. Os padrões de código, o check de cada um e o que os checks não barram estão no ADR-0015.

## Branches

Todo trabalho sai de `development`, a branch padrão, numa branch curta (`feat/<issue>-<slug>`, `fix/…`, `chore/…`, `docs/…`, `spike/…`) e volta para ela por pull request. A `main` é a versão promovida: só recebe de `development`, por pull request, quando um épico fecha ou quando o fundador decide. A branch do pull request é apagada no merge. O porquê está no ADR-0016.

## Estrutura de pastas

```
apps/
  api/            API em Hono: HTTP e, mais adiante, SSE. Casca de transporte, sem regra de negócio.
  web/            Web app em React + Vite + Tailwind + shadcn/ui.
  run-worker/     Lugar reservado: worker de execução durável (Temporal).
  connectors/     Lugar reservado: worker de sincronização de fontes externas.
packages/
  contracts/      Formatos de requisição, resposta e evento em Zod, usados pela web e pela API.
  domain/         Regras de negócio, casos de uso e acesso ao banco. Não conhece Hono.
    migrations/   SQL das migrations, gerado pelo Drizzle Kit e revisado.
rust/             Workspace Cargo: o Core (núcleo de dados, crates/core) e o cofre de credenciais (crates/credentials).
tests/            Setup compartilhado dos testes de integração.
e2e/              Jornadas de ponta a ponta no navegador (Playwright), o provedor de modelos simulado da demonstração e as fontes simuladas da Library.
scripts/          Comando de desenvolvimento e checagens.
docs/             Mapa da documentação, decisões de arquitetura (adr/) e glossário.
architecture/     Modelo de arquitetura em LikeC4.
docker/           Arquivos de apoio do compose.yaml.
```

Quem pode importar quem:

- `contracts` só importa `zod`.
- `domain` importa `contracts`, Drizzle, `pg` e o cliente Redis. Não importa Hono nem os apps.
- `api` importa a API pública de `domain`, `contracts` e Hono. Não fala com o banco direto.
- `web` importa `contracts` e o tipo das rotas da API (`import type` de `@agora/api/client`), e chama a API com o cliente tipado do Hono, sem geração de código. Mudar um formato em `contracts` quebra a checagem de tipos dos dois lados até os dois serem ajustados.

O Biome (`noRestrictedImports`) e o `bun run check:deps` barram o que sai disso.

## Stack

| Tema | Escolha | Motivo |
| --- | --- | --- |
| Runtime | Node.js 24 | É o que o SDK do Temporal para TypeScript suporta oficialmente; o worker de execução vai rodar nele. |
| Framework da API | Hono, sobre o adaptador para Node | API separada da web, leve, com rotas tipadas reaproveitadas pelo cliente. |
| Contratos e validação | Zod no pacote compartilhado + cliente tipado do Hono | Um formato só para validar na API e tipar na web; a documentação OpenAPI sai dos mesmos formatos. |
| Acesso ao Postgres | Drizzle, com o driver `pg` | Consultas tipadas próximas do SQL; o log das Rooms precisa de transações e locks escritos à mão. |
| Bancos | Um por serviço, no mesmo servidor no início | Isola os dados de cada serviço sem dobrar a operação. |
| Repositório | Um só: workspaces do Bun + workspace Cargo | Uma mudança que toca web e API é um único pull request. |
| Instalação e bundle | Bun, com o Node como runtime | Entra no ecossistema do Bun onde o risco é baixo; o runtime do Bun ainda não serve ao worker do Temporal nem à telemetria. |
| Testes | Vitest, com Postgres e Valkey reais em contêiner | Banco simulado não detecta erros de lock e de concorrência. |
| Lint e formatação | Biome | Rápido e aceita regras próprias do projeto. |
| Hospedagem | Adiada | Depende de créditos; nada no código pode amarrar a uma nuvem. |

Versões em uso: TypeScript 7, Hono 4, Zod 4, Vitest 5, Biome 2, React 19, Vite 8, Tailwind 4, Postgres 18 e Valkey 9.1 (imagem `valkey/valkey:9.1-alpine`; o patch acompanha as correções de segurança). O Drizzle está na 0.45 (com Drizzle Kit 0.31), a última versão estável: a 1.0 ainda é pré-lançamento (`rc`) e fica para quando sair.

Os pacotes TypeScript não têm passo de compilação entre si: cada um exporta os arquivos `.ts`, e o Node 24 os executa direto. Só a imagem da API usa um bundle.

## Um banco por serviço

Cada serviço é dono do seu banco Postgres e o conhece por uma variável de ambiente própria. Nenhum serviço lê ou grava nas tabelas de outro: eles conversam por HTTP.

- Hoje só existe o banco da API, `agora_api`, no endereço da variável `API_DATABASE_URL`.
- No início todos os bancos ficam no mesmo servidor Postgres. Separar depois é trocar o endereço na variável, sem mudar código.
- Localmente, o servidor do `compose.yaml` já nasce com o banco da API criado (`docker/postgres/init/01-create-databases.sql`). Um serviço novo ganha ali o seu banco e, no `.env.example`, a sua variável (por exemplo `CONNECTORS_DATABASE_URL`).
- O Valkey guarda só estado efêmero (presença, "digitando", distribuição de eventos entre instâncias). A fonte da verdade é o Postgres.

## Migrations

O esquema é descrito em Drizzle, nos arquivos `<módulo>.schema.ts` de `packages/domain`, reunidos em `packages/domain/src/schema.ts`. `bun run db:generate` gera o SQL em `packages/domain/migrations/`; alguém lê o SQL, e é o arquivo revisado que vale.

`bun run db:migrate` aplica os arquivos pendentes na ordem do nome, um arquivo por transação, e registra cada um na tabela de controle `agora_migrations`. Rodar de novo não faz nada. Um arquivo já aplicado não pode ser editado: o comando compara o conteúdo e recusa. Um arquivo que precisa rodar fora de transação (`CREATE INDEX CONCURRENTLY`) começa com a linha `-- agora:no-transaction`. Se o banco da URL não existir, o comando sai com código 1 e diz o nome dele, sem criar nada: em produção, um nome digitado errado em `API_DATABASE_URL` criaria um banco vazio e a API subiria sem dado nenhum. Só com `--create-database` o comando cria o banco que falta, e só o `bun run dev` passa essa opção, para o volume antigo em que o init do `compose.yaml` não rodou (`bun run db:migrate --create-database` faz o mesmo à mão). Várias execuções simultâneas com a opção não se atrapalham: o banco é criado uma vez e as migrations aplicadas uma vez.

O comando recusa, sem aplicar nada, sai com código 1 e registra `migrations refused to run` com o arquivo e o que fazer, quando a pasta e a tabela de controle não combinam:

- **Arquivo pendente com nome anterior ao último aplicado.** Acontece quando dois pull requests criam migrations ao mesmo tempo e o de número menor entra depois. O arquivo novo tem de ficar depois do último aplicado: gere-o de novo sobre a `development` atualizada, como em `docs/DEVELOPMENT.md` ("Número repetido de migration ou de ADR"), porque a pasta `meta` sai do gerador, nunca da mão.
- **Arquivo aplicado que sumiu da pasta.** Uma migration aplicada nunca é apagada; restaure o arquivo.
- **Pasta sem nenhum `.sql`, ou que não existe.** Quase sempre um `MIGRATIONS_DIR` errado; a mensagem diz o caminho procurado.
- **Arquivo aplicado que foi editado.** Crie um arquivo novo em vez de mudar o antigo.

O checksum é calculado sobre os bytes do arquivo, e o `.gitattributes` mantém todo `.sql` com fim de linha LF em qualquer checkout: um arquivo convertido para CRLF pareceria editado e seria recusado.

**Arquivo sem transação.** O marcador `-- agora:no-transaction` só vale na primeira linha (antes dele, só linhas em branco); em outra linha ele é um comentário comum, e o arquivo roda numa transação (um `CREATE INDEX CONCURRENTLY` falha com o erro do Postgres). Um arquivo com o marcador leva um único comando: sem transação, se o segundo comando falhar, o primeiro fica aplicado e o arquivo não é registrado, e a próxima execução falha com "already exists". Se isso acontecer, desfaça à mão o que o arquivo chegou a aplicar (um índice `CONCURRENTLY` que falhou fica inválido: `DROP INDEX CONCURRENTLY` nele) e rode o comando de novo.

A migration inicial é vazia de domínio: depois dela só existe a tabela de controle.

## Configuração

Toda a configuração chega por variáveis de ambiente; o `.env` é só uma conveniência local e não é versionado. O `.env.example` lista todas, com valores que só servem para o `compose.yaml` local.

| Variável | Quem usa | Obrigatória | Para quê |
| --- | --- | --- | --- |
| `API_DATABASE_URL` | API e run worker | sim | Endereço do banco da API, que o run worker divide com ela pelo domínio ([ADR-0004](docs/adr/0004-um-banco-por-servico.md)). O banco precisa existir: as migrations não o criam, salvo no `bun run dev`. |
| `MIGRATIONS_DIR` | comando de migrations da API | não (`packages/domain/migrations`) | Pasta com os arquivos `.sql`. Só a imagem a define (`/app/migrations`), porque lá as migrations não ficam ao lado do código. Uma pasta sem `.sql` faz o comando sair com código 1. |
| `REDIS_URL` | API e run worker | sim | Endereço do Valkey (o esquema da URL continua `redis://`). |
| `PORT` | API | não (3000) | Porta HTTP. |
| `HOST` | API | não (`::`) | Endereço IP em que a API escuta; `::` aceita IPv6 e IPv4. |
| `SHUTDOWN_TIMEOUT_MS` | API | não (10000) | Prazo único, em ms, para encerrar HTTP, Postgres e Valkey. Inteiro de 1 a 2.147.483.647. |
| `OWNER_OPENING_WINDOW_MS` | API | não (1800000) | Janela, em ms, em que uma nova leitura de uma Room por um Owner que não é membro dela não grava outra abertura no log de auditoria (#21): reconexões, recargas e páginas do histórico. Inteiro de 1 em diante. |
| `MESSAGE_MAX_AGENTS`, `AGENT_MAX_QUEUED_RUNS` | API | não (3, 5) | Quantos agents uma mensagem chama e quantos pedidos esperam por agent numa Room; passou um deles, a mensagem é recusada inteira com `too_many_agents` ou `agent_queue_full` ([ADR-0066](docs/adr/0066-agenda-da-room-um-run-por-agent-tetos-na-transacao-da-mensagem.md)). |
| `LOG_LEVEL` | API e run worker | não (`info`) | `debug`, `info`, `warn` ou `error`. |
| `BETTER_AUTH_URL` | API | sim | As rotas do login como o navegador e os provedores as veem: a origem da web mais `/api/auth` ([ADR-0020](docs/adr/0020-better-auth-no-lugar-do-workos.md)). |
| `BETTER_AUTH_SECRET` | API | sim | Assina os cookies de sessão e cifra os tokens dos provedores; ao menos 32 caracteres (`openssl rand -base64 32`). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | API | sim | Cliente OAuth do Google; o endereço de retorno é `<BETTER_AUTH_URL>/callback/google`. |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | API | sim | Cliente OAuth da Microsoft (Entra); o endereço de retorno é `<BETTER_AUTH_URL>/callback/microsoft`. |
| `NODE_ENV` | API | não (`production`) | `development`, `test` ou `production`. Outros valores impedem a partida. O `.env.example` traz `development`, para a máquina local subir sem a chave do Resend. |
| `LOG_ERROR_STACK_FULL` | API | não (`false`) | `true` inclui a mensagem na pilha de erro, só com `NODE_ENV=development` explícito. Fora dele, a API recusa a opção. |
| `DEV_SIGN_IN` | API | não (`false`) | `true` liga a entrada sem OAuth, como uma pessoa de exemplo, só com `NODE_ENV=development` explícito. Fora dele, a API recusa subir (ADR-0027). |
| `DEV_RUN_WORKER` | `bun run dev` | não (`true`) | `false` deixa o run worker de fora do `bun run dev`, para rodá-lo num terminal próprio e reiniciá-lo sozinho, como no passo 5 da demonstração. |
| `DEMO_MODEL_PORT`, `DEMO_MODEL_DELAY_MS` | `bun run demo:model` | não (4010, 15000) | Porta do provedor de modelos simulado e quanto ele espera, em ms, antes de responder. |
| `TEMPORAL_ADDRESS` | API, run worker e Connectors | não (`localhost:7233`) | `host:porta` do Temporal: o servidor de desenvolvimento do `compose.yaml` ou o do Temporal Cloud ([ADR-0021](docs/adr/0021-railway-production-hosting.md)). |
| `TEMPORAL_NAMESPACE` | API, run worker e Connectors | não (`default`) | Namespace do Temporal. |
| `TEMPORAL_API_KEY` | API, run worker e Connectors | no Temporal Cloud, sim | Chave de API do Temporal Cloud; liga o TLS. Vazia, a conexão é sem TLS (só o servidor de desenvolvimento). |
| `OPENAI_API_KEY` | run worker | sim | Chave do provedor de modelos. Os testes simulam o provedor e não usam chave. |
| `OPENAI_BASE_URL` | run worker | não | Um endereço que fala a API da OpenAI no lugar dela; o teste da imagem aponta para um provedor simulado. |
| `OPENAI_MODELS` | API | não | Modelos da OpenAI que a `OPENAI_API_KEY` do run worker pode chamar, separados por vírgula (`gpt-5`, `gpt-5-mini`, `gpt-4.1`). O editor de agent oferece só esses (#646); um id fora do catálogo impede a partida. Vazia, o catálogo inteiro. |
| `SUBSCRIPTION_PROVIDERS` | API | não | Providers de assinatura ligados no catálogo, separados por vírgula (`openai-codex`, `anthropic`). Só flags, sem tokens ([`docs/subscription-models.md`](docs/subscription-models.md), ADR-0076). Vazia, o catálogo é o de API. |
| `CODEX_OAUTH_CREDENTIAL`, `ANTHROPIC_OAUTH_CREDENTIAL` | run worker | não | Semente OAuth de cada assinatura, o objeto JSON do login do pi. Depois da primeira renovação, vale o arquivo em `SUBSCRIPTION_CREDENTIALS_DIR`. Vazia, o modelo daquele provider não roda. |
| `SUBSCRIPTION_WORKSPACE_IDS` | API e run worker | com assinatura, sim | UUIDs dos workspaces internos que veem e usam os modelos de assinatura, sem o prefixo `workspace_`, separados por vírgula. Tem de ser igual nos dois serviços. |
| `SUBSCRIPTION_CREDENTIALS_DIR` | run worker | com assinatura, sim | Diretório privado num volume persistente onde ficam os tokens renovados. Uma réplica só do run worker. |
| `OUTPUT_CHECKER_MODEL` | run worker | não | Modelo da OpenAI do Output Checker, que pontua em sombra cada resposta postada com fontes e grava o veredito no log de auditoria, sem segurar nada (#302, ADR-0057). Vazio, ele fica desligado e nada é chamado. `bun run --cwd apps/run-worker output-checker:try` pontua três respostas de exemplo contra a OpenAI de verdade. |
| `OUTPUT_CHECKER_TIMEOUT_MS` | run worker | não (8000) | Tempo máximo de uma chamada do Output Checker; passado, ela é abortada e, na segunda tentativa, gravada como `output_check.failed` com `timeout`. No máximo 9000, abaixo dos 10 s do passo. |
| `RUN_HEARTBEAT_INTERVAL_MS`, `RUN_HEARTBEAT_TIMEOUT_MS`, `RUN_MAX_HEARTBEAT_THROTTLE_MS` | run worker | não (2000, 30000, 2000) | Heartbeat da activity do modelo. O cancelamento só chega numa resposta de heartbeat: o tempo de parada é de até o maior dos dois intervalos (#18). |
| `RUN_MODEL_TIMEOUT_MS`, `RUN_MODEL_MAX_ATTEMPTS`, `RUN_MODEL_RETRY_INITIAL_MS` | run worker | não (1200000, 4, 2000) | Tempo máximo de uma tentativa da activity do modelo, número máximo de tentativas e a primeira espera entre elas, que dobra a cada nova tentativa (#20). O tempo da tentativa tem de ser maior que `RUN_WAIT_MAX_MS`, porque a espera por outro run acontece dentro dela (#385). |
| `RUN_STREAM_IDLE_TIMEOUT_MS` | run worker | não (60000) | Tempo máximo sem nenhum evento do stream do modelo; passado, a chamada é abortada e a tentativa é repetida. Esgotadas as tentativas, o run termina em `failed` com motivo `timeout` (#37). Valor de partida, a calibrar: modelos de raciocínio ficam muito tempo sem escrever. |
| `RUN_MAX_STEPS`, `RUN_MAX_ACTIVE_MS`, `RUN_MAX_COST_USD` | run worker | não (64, 1800000, 5) | Limites de um run: chamadas ao modelo, tempo de trabalho ativo e custo em US$. Atingido um, o run para sem postar e termina em `limit_reached` (ADR-0036). |
| `RUN_PERMISSIONS_MAX_REDOS` | run worker | não (2) | Quantas vezes um run gera de novo a resposta quando as permissões da Room mudaram enquanto ele trabalhava, dentro dos mesmos limites. Esgotadas, o run termina em `failed` com motivo `permissions_changed` (#305). |
| `ROOM_MAX_ACTIVE_RUNS` | run worker | não (3) | Quantos runs trabalham ao mesmo tempo numa Room; o próximo espera na agenda da Room. Quem aguarda aprovação não conta ([ADR-0066](docs/adr/0066-agenda-da-room-um-run-por-agent-tetos-na-transacao-da-mensagem.md)). |
| `ROOM_SCHEDULE_CHECK_INTERVAL_MS` | run worker | não (60000) | De quanto em quanto tempo a agenda da Room pergunta aos runs que ela não acompanha mais (iniciados antes de ela continuar como nova) se ainda estão abertos, enquanto houver um deles ativo; o que terminou à força libera o lugar ([ADR-0066](docs/adr/0066-agenda-da-room-um-run-por-agent-tetos-na-transacao-da-mensagem.md)). |
| `RUN_WAIT_POLL_MS`, `RUN_WAIT_MAX_MS` | run worker | não (2000, 600000) | De quanto em quanto tempo um run que espera por outro (`wait_for_run`) relê se ele terminou, e por quanto tempo no máximo; passado o máximo, o run segue sem o outro ([ADR-0068](docs/adr/0068-quadro-de-atividade-no-contexto-e-espera-por-run-pedido-antes.md)). |
| `RUN_DAILY_COST_ALERT_USD` | run worker | não (20) | Limiar, em US$, do custo de um dia (UTC) dos runs de um workspace. Passado, o worker registra o alerta `workspace daily run cost above threshold`, uma vez por dia e workspace (#22). |
| `RUN_MAX_DURATION_MS` | run worker | não (2700000) | Rede de segurança do tempo total do run, maior que `RUN_MAX_ACTIVE_MS` (o worker recusa subir se não for); vencida, o run termina em `failed` com motivo `timeout`. |
| `RUN_CONTEXT_TOKENS` | run worker | não (16000) | Orçamento, em tokens, da seção de contexto (data, Room e quem está nela) e das mensagens da Room enviadas ao modelo: depois da seção, entram as mensagens mais recentes que couberem, sempre com a do pedido. |
| `RUN_SEARCH_TOP_K_BY_MODEL` | run worker | não (`gpt-5=32,gpt-5-mini=32,gpt-4.1=32`) | Quantos trechos cada busca do agent pede ao Core, por modelo, em pares `modelo=k` separados por vírgula, `k` de 1 a 100 ([ADR-0048](docs/adr/0048-busca-do-agent-por-tool-com-refs-do-servidor-e-citacoes-no-message-posted.md)). |
| `RUN_SEARCH_TOP_K` | run worker | não (16) | Quantos trechos pede a busca de um modelo que `RUN_SEARCH_TOP_K_BY_MODEL` não nomeia, de 1 a 100. |
| `RUN_STUCK_AFTER_MS`, `RUN_STUCK_CHECK_INTERVAL_MS` | run worker | não (600000, 60000) | Um run parado em `queued` ou `working` além desse tempo gera o aviso `run stuck`, uma vez por run; a conferência roda a cada intervalo. |
| `RUN_RELAUNCH_AFTER_MS`, `RUN_RELAUNCH_CHECK_INTERVAL_MS` | run worker | não (5000, 5000) | Um run ainda `queued` além desse tempo e sem workflow no Temporal é lançado de novo (ADR-0034); a conferência roda a cada intervalo. |
| `SHUTDOWN_GRACE_MS` | run worker | não (0) | Quanto o encerramento espera as activities em andamento; com 0, elas são canceladas e o Temporal as repete em outro worker. |
| `RESEND_API_KEY` | API | em produção, sim | Chave do Resend que envia o convite e o link de entrada por email (#134). Sem ela, fora de produção, o email não sai: a API registra no log que não enviou, e o convite devolve o link para copiar. Com `NODE_ENV=production` (o padrão), a API recusa subir sem ela. Nunca vai para o log. |
| `RESEND_FROM` | API | com `RESEND_API_KEY`, sim | Remetente, `Nome <endereço>` ou só o endereço, num domínio verificado no Resend: `Ágora <no-reply@tryagora.ai>`. |
| `API_ORIGIN` | web | na imagem, sim | Para onde `/api` é encaminhado. |
| `NGINX_RESOLVER` | web | na imagem, sim | Servidor DNS com que o nginx resolve `API_ORIGIN` de novo a cada 10 s, para achar a API depois de um redeploy: `127.0.0.11` numa rede do Docker. |
| `LIBRARY_UPLOAD_MAX_BYTES` | web | não (52428800) | O mesmo valor dado à API. O nginx aceita no envio de arquivo à Library (`/api/library/files`) esse tamanho mais 64 KiB do formulário e recusa o resto com 413 `payload_too_large`, antes da API; as outras rotas ficam no 1 MB do nginx. A web recusa subir com um valor que não seja um número de bytes. |
| `WEB_PORT` | web, em desenvolvimento | não (5173) | Porta do Vite. |
| `CORE_URL`, `CORE_API_TOKEN` | API | não; os dois juntos | Endereço interno do Core e o token `api` de `CORE_CALLER_TOKENS` (ao menos 32 caracteres). A Library navega pelos data sources e confere os itens de uma Collection nele ([ADR-0045](docs/adr/0045-collections-e-grants-no-modulo-library-com-a-arvore-do-core-por-uma-porta.md)). Sem eles, a API sobe e as rotas da Library falham. |
| `CORE_URL`, `CORE_RUN_WORKER_TOKEN` | run worker | não; os dois juntos | Endereço interno do Core e o token `run-worker` de `CORE_CALLER_TOKENS` (ao menos 32 caracteres). A tool `search_library` do agent busca nele, só nas Collections da Room ([ADR-0048](docs/adr/0048-busca-do-agent-por-tool-com-refs-do-servidor-e-citacoes-no-message-posted.md)). Sem eles, o worker sobe e cada busca falha como tool que falhou. |
| `CREDENTIALS_URL`, `CREDENTIALS_API_TOKEN` | API | não; os dois juntos | Endereço interno do cofre e o token `api` de `CREDENTIALS_CALLER_TOKENS` (ao menos 32 caracteres). O Owner conecta o Notion e o Drive por ele: o cofre monta o endereço de autorização e troca o código ([ADR-0044](docs/adr/0044-connectors-com-banco-proprio-e-fila-de-upsert-no-temporal.md)). Sem eles, a API sobe e conectar uma fonte falha. Nunca vai para o log. |
| `CREDENTIALS_URL`, `CREDENTIALS_RUN_WORKER_TOKEN` | run worker | não; os dois juntos | Endereço interno do cofre e o token `run-worker` de `CREDENTIALS_CALLER_TOKENS` (ao menos 32 caracteres). Uma operação de uma Tool lê nele o token da conta da Tool, a cada chamada ([ADR-0064](docs/adr/0064-tools-no-run-filtradas-pela-room-com-leitura-no-laco-e-resultado-rotulado.md)). Sem eles, o worker sobe e cada operação diz ao agent que a Tool não respondeu. Nunca vai para o log. |
| `CONNECTORS_URL` | API | não; junto com `CONNECTORS_API_TOKEN` | Endereço interno dos Connectors. Os arquivos enviados à Library vão para lá ([ADR-0046](docs/adr/0046-connection-de-arquivos-no-modulo-library-e-envio-pela-api-aos-connectors.md)). Sem ele, a API sobe e o envio e a lista de arquivos falham. |
| `TOOL_SERVER_ALLOWED_HOSTS` | API e run worker | não (vazio) | Hosts de servidores MCP de Tools (`host:port`, separados por vírgula) que a API pode chamar por HTTP simples num endereço desta máquina, como o Linear falso em desenvolvimento. Vazio, todo servidor de Tool tem de ser `https` num endereço público ([ADR-0063](docs/adr/0063-tools-por-servidor-mcp-no-modulo-library-com-o-token-no-cofre.md)). A API recusa subir com ele em produção, e o run worker só o aceita com `NODE_ENV=development` (#384). |
| `TOOL_CATALOG_CLIENTS` | API | não (`[]`) | Os clientes OAuth que o catálogo de Tools registrou antes com o servidor de autorização de um servidor MCP (#642), em JSON: `[{"serverUrl","clientId","clientSecret","tokenEndpointAuthMethod","issuer"}]`. O cliente de um servidor listado vai em toda autorização nele; sem ele, o cofre registra um cliente dinâmico ([ADR-0077](docs/adr/0077-oauth-de-servidor-mcp-remoto-no-cofre-com-o-cliente-na-conexao-do-workspace.md)). A API recusa subir com um valor que não seja JSON nesse formato. |
| `LIBRARY_UPLOAD_MAX_BYTES`, `LIBRARY_UPLOAD_TYPES` | API | não (52428800 e `md,txt,pdf,docx,pptx,csv`) | O maior arquivo que a Library aceita, em bytes, e os tipos aceitos, separados por vírgula. A API confere os dois antes de repassar o arquivo aos Connectors. Ao mudar o tamanho, dê o mesmo valor à web. |
| `CORE_DATABASE_URL` | Core | sim | Endereço do banco próprio do Core, `agora_core` ([ADR-0042](docs/adr/0042-core-em-rust-com-qdrant-filtro-obrigatorio-e-tipos-gerados.md)). O banco precisa existir; o Core aplica as próprias migrations ao subir. |
| `QDRANT_URL`, `QDRANT_API_KEY` | Core | o endereço, sim; a chave, só se o Qdrant pedir | Qdrant por gRPC (porta 6334 no `compose.yaml`). |
| `CORE_CALLER_TOKENS` | Core | sim | Um token por serviço que chama o Core, `api=<token>,connectors=<token>,run-worker=<token>`, cada um com ao menos 32 caracteres. Nunca vai para o log. |
| `CORE_PORT` | Core | não (3100) | Porta HTTP do Core. |
| `CORE_MAX_DOCUMENT_TEXT_BYTES` | Core | não (2000000) | Texto guardado por documento; o que passa é cortado e a resposta diz `truncated`. |
| `CORE_MAX_TABLE_ROWS` | Core | não (50000) | Linhas lidas de uma tabela (CSV) na extração; as que passam ficam fora e a resposta diz `truncated`. |
| `CORE_INDEX_SWEEP_INTERVAL_SECONDS` | Core | não (600; de 60 a 86400) | Período da varredura do índice, que tira do Qdrant os trechos de escritas e remoções que falharam e ninguém repetiu ([ADR-0042](docs/adr/0042-core-em-rust-com-qdrant-filtro-obrigatorio-e-tipos-gerados.md), #507). |
| `CORE_INDEX_SWEEP_GRACE_SECONDS` | Core | não (900; de 60 a 2592000) | Idade mínima de uma escrita registrada ou de uma limpeza pendente para a varredura tomá-la; bem acima do que uma escrita leva. |
| `CORE_EMBEDDER` | Core | não (`openai`) | O embedder: `openai` ou `fake`, o falso determinístico dos testes, para desenvolvimento, as jornadas e o smoke, nunca em produção. Outro valor recusa a partida. O log da partida diz o modelo e a collection ([ADR-0042](docs/adr/0042-core-em-rust-com-qdrant-filtro-obrigatorio-e-tipos-gerados.md), #504). |
| `CORE_OPENAI_API_KEY` | Core | com `CORE_EMBEDDER=openai`, sim | Chave dos embeddings (`text-embedding-3-small`). Sem ela, o Core recusa a partida, em vez de trocar para o falso e mover os documentos para outra collection. |
| `CONNECTORS_DATABASE_URL` | Connectors | sim | Endereço do banco próprio dos Connectors, `agora_connectors` ([ADR-0044](docs/adr/0044-connectors-com-banco-proprio-e-fila-de-upsert-no-temporal.md)); o serviço não conhece outro. Aplica as próprias migrations ao subir; com `NODE_ENV=development`, cria o banco se faltar. |
| `CONNECTORS_API_TOKEN` | Connectors e API | sim nos Connectors; na API, junto com `CONNECTORS_URL` | Token que a API apresenta nas rotas internas (`/v1/*`), com ao menos 32 caracteres. Nunca vai para o log. |
| `CONNECTORS_CORE_URL`, `CONNECTORS_CORE_TOKEN` | Connectors | sim | Endereço do Core e o token dos Connectors no `CORE_CALLER_TOKENS` dele. |
| `CONNECTORS_CORE_TIMEOUT_MS` | Connectors | não (120000) | Tempo máximo de uma chamada ao Core; vencido, a tentativa é repetida. |
| `CONNECTORS_S3_ENDPOINT`, `CONNECTORS_S3_REGION`, `CONNECTORS_S3_BUCKET`, `CONNECTORS_S3_ACCESS_KEY_ID`, `CONNECTORS_S3_SECRET_ACCESS_KEY`, `CONNECTORS_S3_FORCE_PATH_STYLE` | Connectors | o bucket e as credenciais, sim; os demais, não (endpoint da AWS, `us-east-1`, `false`) | Armazenamento de objetos dos payloads da fila e dos arquivos enviados: o bucket do Railway no staging, o serviço `s3` do `compose.yaml` aqui (com `CONNECTORS_S3_FORCE_PATH_STYLE=true`). O endpoint precisa ser alcançável pelo navegador: o arquivo de uma citação abre por um endereço assinado nele ([ADR-0048](docs/adr/0048-busca-do-agent-por-tool-com-refs-do-servidor-e-citacoes-no-message-posted.md)). |
| `CONNECTORS_UPSERT_CONCURRENCY`, `CONNECTORS_UPSERT_MAX_ATTEMPTS`, `CONNECTORS_UPSERT_RETRY_INITIAL_MS`, `CONNECTORS_UPSERT_RETRY_MAX_MS` | Connectors | não (4, 10, 2000, 300000) | Vazão e novas tentativas da fila de upsert: quantos documentos vão ao Core ao mesmo tempo, tentativas e a espera, que dobra a cada tentativa até o teto. |
| `CONNECTORS_CREDENTIALS_URL`, `CONNECTORS_CREDENTIALS_TOKEN` | Connectors | não; os dois juntos | O cofre e o token `connectors` do `CREDENTIALS_CALLER_TOKENS`, para ler o access token de uma Connection a cada lote do sync ([ADR-0049](docs/adr/0049-connector-do-notion-por-http-com-lista-de-trabalho-e-estado-nos-connectors.md)). Sem eles o serviço sobe e as Connections do Notion respondem como indisponíveis. |
| `CONNECTORS_NOTION_API_URL`, `CONNECTORS_NOTION_VERSION`, `CONNECTORS_NOTION_MIN_INTERVAL_MS` | Connectors | não (`https://api.notion.com`, `2026-03-11`, 350) | A API pública do Notion, a versão pedida em toda chamada e o menor intervalo entre duas chamadas de um sync, cerca de 3 por segundo ([ADR-0049](docs/adr/0049-connector-do-notion-por-http-com-lista-de-trabalho-e-estado-nos-connectors.md)). |
| `CONNECTORS_GOOGLE_DRIVE_API_URL`, `CONNECTORS_GOOGLE_SHEETS_API_URL`, `CONNECTORS_GOOGLE_DRIVE_MIN_INTERVAL_MS`, `CONNECTORS_GOOGLE_SHEETS_MIN_INTERVAL_MS` | Connectors | não (`https://www.googleapis.com`, `https://sheets.googleapis.com`, 100, 1000) | A Drive API v3 e a Sheets API v4 do Google e o menor intervalo entre duas chamadas de um sync a cada uma; a Sheets API dá 60 leituras por minuto por usuário ([ADR-0050](docs/adr/0050-connector-do-google-drive-por-http-com-pastas-tipos-e-ignorados.md)). |
| `CONNECTORS_SYNC_CONCURRENCY` | Connectors | não (2) | Quantos syncs leem as suas fontes ao mesmo tempo, num worker. |
| `CONNECTORS_ROOTS_CONCURRENCY` | Connectors | não (2) | Quantas leituras das raízes do Notion rodam ao mesmo tempo, no worker da task queue `connectors-roots` (ADR-0085). |
| `CONNECTORS_SYNC_MAX_ATTEMPTS`, `CONNECTORS_SYNC_RETRY_INITIAL_MS`, `CONNECTORS_SYNC_RETRY_MAX_MS` | Connectors | não (12, 5000, 600000) | Novas tentativas de um lote do sync (ler a fonte, olhar as mudanças, tirar do Core), com a espera dobrando até o teto. Esgotadas, o sync fica atrasado e repete o passo depois de uma espera que começa no teto e dobra até uma hora (#317). |
| `CONNECTORS_GOOGLE_DRIVE_CYCLE_INTERVAL_MS` | Connectors | não (300000) | Depois da carga, de quanto em quanto tempo um connector do Google Drive lê as mudanças do Drive pela Changes API ([ADR-0050](docs/adr/0050-connector-do-google-drive-por-http-com-pastas-tipos-e-ignorados.md), #254). |
| `CONNECTORS_NOTION_CYCLE_INTERVAL_MS`, `CONNECTORS_NOTION_SWEEP_INTERVAL_MS` | Connectors | não (120000, 600000) | Depois da carga, de quanto em quanto tempo um connector do Notion lê o que mudou e varre o que sumiu da seleção; a varredura não pode ser mais frequente que o ciclo ([ADR-0049](docs/adr/0049-connector-do-notion-por-http-com-lista-de-trabalho-e-estado-nos-connectors.md), #252). |
| `CONNECTORS_PORT` | Connectors | não (3300) | Porta HTTP dos Connectors. |
| `TEST_S3_URL` | testes dos Connectors | sim | Servidor S3 dos testes, com as credenciais no endereço (`http://<chave>:<segredo>@host:porta`); cada arquivo de teste cria o próprio bucket e o apaga no fim. |
| `CREDENTIALS_DATABASE_URL` | Connection Credentials | sim | Endereço do banco próprio do cofre, `agora_credentials` ([ADR-0043](docs/adr/0043-cofre-de-credenciais-com-chave-do-ambiente-ate-a-99.md)). O banco precisa existir; o cofre aplica as próprias migrations ao subir. |
| `CREDENTIALS_ENCRYPTION_KEY` | Connection Credentials | sim | Chave que cifra os tokens das Connections: 32 bytes em 64 caracteres hexadecimais (`openssl rand -hex 32`). Sem ela o cofre não sobe. Uma por ambiente; trocá-la deixa ilegíveis os tokens já guardados até a #99. Nunca vai para o log. |
| `CREDENTIALS_CALLER_TOKENS` | Connection Credentials | sim | Um token por serviço que chama o cofre, `api=<token>,connectors=<token>,run-worker=<token>` (o `run-worker` é opcional até a #384), cada um com ao menos 32 caracteres. Só o dos Connectors lê o token de uma fonte, e só o do Run Worker o de uma Tool (`mcp`, [ADR-0063](docs/adr/0063-tools-por-servidor-mcp-no-modulo-library-com-o-token-no-cofre.md)). Nunca vai para o log. |
| `CREDENTIALS_NOTION_CLIENT_ID`, `CREDENTIALS_NOTION_CLIENT_SECRET`, `CREDENTIALS_GOOGLE_CLIENT_ID`, `CREDENTIALS_GOOGLE_CLIENT_SECRET` | Connection Credentials | não; cada par junto | Os clientes OAuth da integração pública do Notion e do Google (#239). Só no ambiente do cofre. Sem o par, o cofre sobe e conectar aquela fonte responde `provider_not_configured`. Os endpoints de cada provedor mudam por `CREDENTIALS_<NOTION\|GOOGLE>_AUTHORIZE_URL`, `_TOKEN_URL` e `CREDENTIALS_GOOGLE_ACCOUNT_URL`, para um provedor falso ([ADR-0043](docs/adr/0043-cofre-de-credenciais-com-chave-do-ambiente-ate-a-99.md)). O secret nunca vai para o log. |
| `CREDENTIALS_MCP_ALLOWED_HOSTS` | Connection Credentials | não (vazio) | Hosts de servidores MCP (`host:port`, separados por vírgula) que o cofre pode chamar por HTTP simples num endereço desta máquina ao descobrir o servidor de autorização (#621), como o `TOOL_SERVER_ALLOWED_HOSTS` da API. Só aceita `127.0.0.1`, `[::1]` ou `localhost` com porta: com outro host o cofre não sobe ([ADR-0077](docs/adr/0077-oauth-de-servidor-mcp-remoto-no-cofre-com-o-cliente-na-conexao-do-workspace.md)). Vazio, que é o certo em produção, todo servidor e todo endereço dos metadados dele têm de ser `https` num endereço público. |
| `CREDENTIALS_PORT` | Connection Credentials | não (3200) | Porta HTTP do cofre. |
| `TEST_DATABASE_ADMIN_URL`, `TEST_REDIS_URL` | testes | sim | Postgres (com permissão de criar bancos) e Valkey dos testes. |
| `TEST_QDRANT_URL` | testes do Core (`cargo test`) | sim | Qdrant dos testes do Core, por gRPC; cada teste cria a própria collection do Qdrant e a apaga no fim. Os testes leem do ambiente ou do `.env`. |
| `POSTGRES_PORT`, `REDIS_PORT`, `TEMPORAL_PORT`, `TEMPORAL_UI_PORT`, `QDRANT_PORT`, `QDRANT_GRPC_PORT`, `S3_PORT` | `compose.yaml` | não | Portas publicadas na sua máquina, só em `127.0.0.1`. |

A API valida as variáveis ao subir. Se faltar uma obrigatória, ela não sobe e a mensagem diz o nome: `Invalid environment: API_DATABASE_URL is required`.

Um valor fora da lista de `NODE_ENV`, como `NODE_ENV=staging`, também impede a partida, mesmo com `LOG_ERROR_STACK_FULL=false`. Por padrão, o log registra só os quadros da pilha, sem a mensagem da exceção; para depuração local, use `NODE_ENV=development LOG_ERROR_STACK_FULL=true`.

## Imagens de contêiner

Cada serviço tem a sua imagem, construída a partir da raiz do repositório (as do Core e do cofre, a partir de `rust/`), e sobe só com variáveis de ambiente. Nada depende de um provedor de nuvem.

```bash
docker build -f apps/api/Dockerfile -t agora-api .
docker build -f apps/web/Dockerfile -t agora-web .
docker build -f apps/run-worker/Dockerfile -t agora-run-worker .
docker build -f rust/crates/core/Dockerfile -t agora-core rust
docker build -f rust/crates/credentials/Dockerfile -t agora-credentials rust

docker run -e API_DATABASE_URL=... agora-api node dist/migrate.mjs   # aplica as migrations; o banco precisa existir
docker run -p 3000:3000 -e API_DATABASE_URL=... -e REDIS_URL=... -e BETTER_AUTH_URL=https://<endereço-da-web>/api/auth -e BETTER_AUTH_SECRET=... -e GOOGLE_CLIENT_ID=... -e GOOGLE_CLIENT_SECRET=... -e MICROSOFT_CLIENT_ID=... -e MICROSOFT_CLIENT_SECRET=... -e RESEND_API_KEY=... -e RESEND_FROM=... agora-api
docker run -p 8080:8080 -e API_ORIGIN=http://<endereço-da-api>:3000 -e NGINX_RESOLVER=<servidor-dns> agora-web
docker run -p 3100:3100 -e CORE_DATABASE_URL=... -e QDRANT_URL=... -e CORE_CALLER_TOKENS=api=... -e CORE_OPENAI_API_KEY=... agora-core
docker run -p 3200:3200 -e CREDENTIALS_DATABASE_URL=... -e CREDENTIALS_ENCRYPTION_KEY=... -e CREDENTIALS_CALLER_TOKENS=api=...,connectors=... agora-credentials
```

A imagem da web serve os arquivos estáticos com nginx e encaminha `/api` para `API_ORIGIN`, de modo que o navegador sempre fala com uma origem só. O ambiente de staging, e como operá-lo, está em [`docs/staging.md`](docs/staging.md).

## Observabilidade

A API escreve uma linha JSON por evento na saída padrão. Toda requisição recebe um id, devolvido no cabeçalho `x-request-id` e repetido em cada linha de log daquela requisição. Erros não tratados são registrados com stack e com o id, e a resposta sai sem detalhes internos. `GET /health` é a sonda: 200 com Postgres e Redis no ar, 503 dizendo qual deles está fora. O conteúdo das mensagens das Rooms não vai para os logs.

## Para agentes de código

- `AGENTS.md` traz as instruções sempre válidas.
- `.agents/skills/` traz os padrões de desenvolvimento, carregados sob demanda. `.claude/skills` é um link para a mesma pasta.
- `docs/README.md` é o mapa da documentação: decisões de arquitetura (`docs/adr/`), glossário (`docs/GLOSSARY.md`), modelo de arquitetura (`architecture/`) e modelo de pull request.
