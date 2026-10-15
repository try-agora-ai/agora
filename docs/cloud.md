# Ágora nas sessões na nuvem do Claude Code

Como deixar uma sessão na nuvem (claude.ai/code ou a aba Code do app do celular) pronta para instalar as dependências, subir Postgres e Valkey e rodar `bun run verify` sozinha. Toda afirmação sobre o produto da Anthropic traz o link da documentação de onde veio; o que não deu para testar daqui está na [última seção](#o-que-não-foi-possível-verificar-daqui).

## Como funciona

| Peça | Onde fica | Quando roda | O que faz |
| --- | --- | --- | --- |
| Setup script | Campo **Setup script** do ambiente (cópia de `scripts/cloud/setup.sh`) | Antes de o Claude Code iniciar; o resultado fica em cache | Instala o Node 24 em `/opt/node24` (versão e SHA-256 fixados no script) e o Bun do `packageManager` |
| Hook `SessionStart` | `.claude/settings.json` chama `scripts/cloud/session-start.sh` | Em toda sessão, nova ou retomada | `bun install`, sobe o Postgres da imagem e o Valkey (ou, se ele não subir, o Redis da imagem, com aviso), cria usuário e banco, escreve o `.env` e imprime uma linha de resumo |

Os fatos que definiram esse desenho:

- A imagem traz Node 20, 21 e 22 (o 22 no `PATH`), PostgreSQL 16, Redis 7.0 e Docker. O Ágora exige Node 24, que portanto precisa ser instalado. Ela não traz o Valkey, que é o servidor do Ágora ([ADR-0017](adr/0017-valkey-no-lugar-do-redis.md)): ele vem do Docker Hub, que o nível de rede `Trusted` libera. [Installed tools](https://code.claude.com/docs/en/cloud-environments#installed-tools)
- O setup script roda como root no Ubuntu 24.04 antes de o Claude Code iniciar. Se termina em cerca de cinco minutos, o disco vira um cache reaproveitado pelas sessões seguintes, refeito quando o script ou a rede do ambiente mudam e a cada sete dias. O cache guarda arquivos, não processos: banco iniciado no setup script não chega à sessão. [Setup scripts](https://code.claude.com/docs/en/cloud-environments#setup-scripts), [Environment caching](https://code.claude.com/docs/en/cloud-environments#environment-caching)
- Postgres e Redis vêm instalados e parados; sobem com `service postgresql start` e `service redis-server start`. [Start services](https://code.claude.com/docs/en/cloud-environments#start-services)
- O hook `SessionStart` do repositório roda em sessões locais e na nuvem, inclusive ao retomar. Na nuvem a variável `CLAUDE_CODE_REMOTE` vale `true`, e nunca na máquina local: é por ela que o script sai sem fazer nada fora da nuvem. [Setup scripts vs. SessionStart hooks](https://code.claude.com/docs/en/cloud-environments#setup-scripts-vs-sessionstart-hooks), [Install dependencies with a SessionStart hook](https://code.claude.com/docs/en/cloud-environments#install-dependencies-with-a-sessionstart-hook)
- O `PATH` com o Node 24 chega aos comandos do Claude pelo arquivo apontado por `CLAUDE_ENV_FILE`. A saída padrão de um hook `SessionStart` que termina com código 0 entra no contexto do Claude; a de um hook que falha não entra. Por isso, chamado com `--hook`, o script imprime a falha e o que fazer e sai com 0. [Hooks: SessionStart](https://code.claude.com/docs/en/hooks#sessionstart)
- A sessão começa de um clone novo do repositório: `AGENTS.md`, os hooks de `.claude/settings.json` e `.claude/skills/` chegam; `~/.claude` e `.claude/settings.local.json` não. Os hooks do repositório só valem em sessão com um repositório só. [What carries over from your setup](https://code.claude.com/docs/en/cloud-environments#what-carries-over-from-your-setup), [Settings in cloud sessions](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions)

## Passo a passo na interface

Faça uma vez, pelo navegador. A documentação só descreve a criação e a edição de ambientes em claude.ai/code e no app Desktop. [Configure your environment](https://code.claude.com/docs/en/cloud-environments#configure-your-environment)

1. Entre em [claude.ai/code](https://claude.ai/code) e conecte o GitHub. O repositório é privado: instale o [Claude GitHub App](https://github.com/apps/claude/installations/new) na organização `try-agora-ai` com acesso a `agora`. [Connect GitHub](https://code.claude.com/docs/en/web-quickstart#connect-github)
2. Clique no ícone de nuvem com o nome do ambiente, acima da caixa de mensagem, escolha **Cloud** e depois **Add cloud environment** (ou a engrenagem do ambiente **Default** para editá-lo).
3. **Name:** `agora`.
4. **Network access:** `Trusted`. É o padrão e já libera tudo o que os scripts usam: `nodejs.org`, `registry.npmjs.org`, os repositórios do Ubuntu e o Docker Hub. Não é preciso liberar nenhum domínio a mais; `Full` não é necessário. Se um dia usar `Custom`, marque **Also include default list of common package managers**. [Access levels](https://code.claude.com/docs/en/cloud-environments#access-levels), [Default allowed domains](https://code.claude.com/docs/en/cloud-environments#default-allowed-domains)
5. **Environment variables:** deixe vazio. Nenhuma variável é obrigatória e nenhum segredo entra aqui: os valores ficam visíveis para quem usa o ambiente. A única opcional é `AGORA_CLOUD_INFRA=compose` (veja [Postgres e Valkey](#postgres-e-valkey-o-que-sobe-em-cada-modo)). Não defina `AGORA_CLOUD_REDIS_FALLBACK` aqui: quem a escreve é o hook, no `.env`. [Set environment variables](https://code.claude.com/docs/en/cloud-environments#set-environment-variables)
6. **Setup script:** cole o conteúdo inteiro de [`scripts/cloud/setup.sh`](../scripts/cloud/setup.sh). Ele não depende de outro arquivo. Se o arquivo mudar no repositório (versão do Node ou do Bun), cole de novo. Enquanto a cópia estiver velha, nada quebra: o hook roda o `scripts/cloud/setup.sh` do repositório quando falta o Node 24, quando falta o Bun ou quando o Bun não é o do `packageManager`. Se a sessão não iniciar depois deste passo, veja [Se o setup script falhar](#se-o-setup-script-falhar).
7. Salve com **Create environment**.

## Primeira sessão de teste

Pelo navegador: em claude.ai/code, escolha o repositório `try-agora-ai/agora` e o ramo no seletor abaixo da caixa de mensagem, confira que o ambiente é `agora`, escolha o modo de permissão (**Accept edits** para o teste) e envie a mensagem abaixo. Pelo celular: o mesmo, na aba **Code** do app Claude. [Start a task](https://code.claude.com/docs/en/web-quickstart#start-a-task)

```text
Sessão de teste do ambiente da nuvem. Faça e relate cada item, sem corrigir nada:
1. Mostre a linha que começa com [agora-cloud] recebida no início da sessão.
2. Rode `node --version` e `bun --version`.
3. Rode `bun run verify`.
4. Liste as skills do projeto que você enxerga (esperado: `arquitetura`, `testes` e as listadas em `skills-lock.json`).
5. Leia a issue 32 com `gh issue view 32`; se falhar, com `gh api repos/try-agora-ai/agora/issues/32`.
6. Crie o arquivo docs/teste-nuvem.md com uma linha, faça commit e envie o ramo.
```

Depois, abra o indicador de diff (`+1 -0`) e use **Create PR** para abrir o pull request de teste; feche-o sem fazer merge. [Review and iterate](https://code.claude.com/docs/en/web-quickstart#review-and-iterate)

Por último, confira a retomada, que é o sétimo item da lista e só você consegue fazer: feche a aba da sessão, espere a VM pausar (alguns minutos sem uso), reabra a mesma sessão e envie a mensagem abaixo. O ambiente tem de voltar sozinho, sem ninguém subir nada à mão.

```text
7. Retomada: sem subir nada à mão, rode `bun run test` e diga se passou. Mostre também a linha [agora-cloud] mais recente que você recebeu.
```

| Checagem | Esperado | Se falhar |
| --- | --- | --- |
| Linha `[agora-cloud]` | `Up in Ns: Node v24…, Postgres 16… at localhost:5432, Valkey 9.1… at localhost:6379`. Se vier `Redis 7.0… (STAND-IN for Valkey)` e uma linha `WARNING`, o Valkey não subiu e a sessão está no servidor de reserva: veja [a seção abaixo](#postgres-e-valkey-o-que-sobe-em-cada-modo) | Se vier `FAILED`, a própria mensagem diz o comando; peça ao Claude para segui-la e rodar `bash scripts/cloud/session-start.sh`. Se não veio linha nenhuma, o hook não rodou: confira que a sessão tem um repositório só e peça o mesmo comando. |
| `node --version` | `v24.x` | Peça `bash scripts/cloud/setup.sh`. Se o download de `nodejs.org` falhar, confira o nível de rede e use a alternativa comentada no script. Se o Node 24 existe em `/opt/node24/bin` mas não no `PATH`, peça ao Claude para prefixar o `PATH`. |
| `bun run verify` | Termina com sucesso em menos de um minuto | Leia o passo que falhou. `Test Postgres is unreachable`: rode `bash scripts/cloud/session-start.sh`. Falha só em `scripts/supervise.test.mjs`: veja a seção final. Um comando que passa do tempo limite não é encerrado: o Claude Code o move para segundo plano, onde ele continua rodando; peça ao Claude para acompanhar a saída até o fim. Para ele esperar mais em primeiro plano, defina `BASH_DEFAULT_TIMEOUT_MS=600000` no ambiente. [Time limits](https://code.claude.com/docs/en/cloud-environments#time-limits) |
| Skills | `arquitetura` e `testes` | `.claude/skills` é um link para `.agents/skills`; se a nuvem não seguir o link, peça ao Claude para ler `.agents/skills/<nome>/SKILL.md` e abra uma issue para trocar o link por um link por skill. [Skills](https://code.claude.com/docs/en/skills) |
| `gh issue view` | **Deve falhar** com 403: o proxy do GitHub recusa GraphQL, que `gh issue` e `gh pr` usam. `gh api repos/try-agora-ai/agora/issues/32` deve funcionar | Se nem `gh api` funcionar, o Claude GitHub App não alcança o repositório: refaça o passo 1. Um `GH_TOKEN` no ambiente não resolve (recebe o mesmo 403) e seria um segredo exposto. [GitHub proxy](https://code.claude.com/docs/en/cloud-environments#github-proxy) |
| Pull request de teste | Aberto pelo botão **Create PR** | `gh pr create` falha pelo mesmo motivo. Alternativa: `gh api repos/try-agora-ai/agora/pulls -f title=… -f head=<ramo> -f base=development -f body=…`. O proxy recusa apagar ramos e enviar tags. |
| Retomada (fechar, esperar e reabrir a sessão) | `bun run test` passa sem ninguém subir Postgres nem Valkey; o `.env` continua lá | Peça `bash scripts/cloud/session-start.sh` e leia a mensagem. Se só assim os serviços voltam, o hook não rodou ao retomar: registre numa issue, com a linha `[agora-cloud]` que o Claude mostrou (ou a falta dela). |

## Se o setup script falhar

Este caso é diferente dos da tabela acima: quando o setup script termina com erro, a sessão nem inicia, então o hook não roda e não há Claude para ler mensagem alguma. [Script requirements](https://code.claude.com/docs/en/cloud-environments#script-requirements), [Setup script failed](https://code.claude.com/docs/en/web-quickstart#setup-script-failed)

**Como reconhecer.** A sessão para antes de o Claude responder, com o erro **Setup script failed**, e nenhuma linha `[agora-cloud]` aparece. Se, em vez disso, a sessão ficar parada no passo do setup script ou falhar com um erro genérico de contêiner, a causa provável é tempo: veja [New sessions hang or time out during setup](https://code.claude.com/docs/en/web-quickstart#new-sessions-hang-or-time-out-during-setup). O nosso script se limita a cerca de 2,5 minutos no pior caso, para caber nos cinco do cache.

**Onde ver a saída.** Na própria sessão que falhou, junto do erro. Procure as linhas que começam com `[agora-cloud:setup] FAILED:`; elas dizem o que falhou, a causa provável e o que fazer. A documentação não descreve essa tela (só recomenda pôr `set -x` no começo do script para ver o comando que falhou), e daqui não deu para conferir. Se a saída não aparecer, use a correção 3: com o campo vazio é o hook que tenta instalar, e ele entrega a mensagem ao Claude.

**Causas prováveis.**

| Mensagem | Causa provável |
| --- | --- |
| `could not download https://nodejs.org/…` | O download do Node está bloqueado (rede `None`, ou `Custom` sem a lista padrão; ou `nodejs.org` não responde pelo proxy da nuvem, o que não foi possível testar daqui), ou a rede falhou de passagem. |
| `'npm install bun@…' failed or took longer than 45 s` | `registry.npmjs.org` fora da rede do ambiente, ou falha passageira. |
| `the SHA-256 of … is not the expected one` | O arquivo baixado não é o que foi revisado no repositório: download corrompido ou arquivo trocado. |
| Erro de sintaxe ou comando estranho | A cópia colada no campo está incompleta. |

**Correção, nesta ordem.**

1. Confira que **Network access** é `Trusted` e que o campo tem o arquivo inteiro. Inicie uma sessão nova: uma falha passageira de rede some sozinha.
2. Se o download de `nodejs.org` falhar de novo, use a alternativa pelo npm, que só precisa de `registry.npmjs.org`. No campo **Setup script**, ache a linha que contém só `install_node` (logo abaixo de `installing Node`) e troque-a pela linha comentada um pouco mais abaixo, sem o `#`: `npm install --global --prefix "$NODE_DIR" "node@${NODE_VERSION}" "npm@11"`. Salve e inicie uma sessão nova.
3. Para destravar na hora, apague o conteúdo do campo **Setup script**, salve e inicie uma sessão nova. A sessão inicia, o hook tenta instalar o Node e o Bun e, se não conseguir, explica a falha ao Claude em vez de impedir a sessão. Custa alguns segundos a mais por sessão, porque nada fica em cache; cole o script de volta quando a causa estiver resolvida.
4. Se a mensagem for a do SHA-256 e ela se repetir, não contorne: abra uma issue. O hash só muda junto com a versão, num commit revisado.

Mudar o campo **Setup script** refaz o cache do ambiente, então a primeira sessão depois de cada tentativa demora um pouco mais. [Environment caching](https://code.claude.com/docs/en/cloud-environments#environment-caching)

## Postgres e Valkey: o que sobe em cada modo

| Modo | Postgres | Servidor de chave-valor |
| --- | --- | --- |
| `AGORA_CLOUD_INFRA=services` (padrão) | PostgreSQL 16 da imagem | Valkey 9.1, pelo serviço `redis` do `compose.yaml` (a mesma imagem do CI). Se o Docker ou o Docker Hub faltarem: Redis 7.0 da imagem, como reserva |
| `AGORA_CLOUD_INFRA=compose` | Postgres 18 do `compose.yaml` | Valkey 9.1 do `compose.yaml`; sem reserva: se não subir, o hook falha e diz o que fazer |

O CI e o `compose.yaml` usam Postgres 18 e Valkey 9.1. No modo padrão o Postgres é o 16 da imagem, que sobe em segundos e sem rede: hoje a suíte inteira passa nos dois, mas uma migration que use algo só do Postgres 18 passaria no CI e falharia na nuvem.

No modo padrão, o agente não deve rodar `bun run infra:up` (nem `bun run dev`, que roda o mesmo `docker compose up`), embora o `AGENTS.md` peça isso para os testes fora da nuvem. O hook já deixou Postgres e Valkey no ar nas portas 5432 e 6379 e o `.env` apontando para eles; o `docker compose` tentaria publicar a porta do Postgres, que já está ocupada, e falharia. Os testes rodam direto: `bun run test` ou `bun run verify`.

Com `AGORA_CLOUD_INFRA=compose` nas variáveis do ambiente, o hook roda `docker compose up -d --wait postgres redis`: mesmas versões do CI, e `bun run dev` funciona. Custa baixar também a imagem do Postgres a cada sessão nova. [Start services](https://code.claude.com/docs/en/cloud-environments#start-services)

### Quando o Valkey não sobe: o Redis de reserva

A imagem da nuvem só traz o Redis 7.0. O hook tenta primeiro o Valkey: inicia o Docker (até 30 segundos) e roda `docker compose up -d --wait redis` (até 2 minutos, quase tudo o download de cerca de 45 MB). Se qualquer dos dois falhar, ele sobe o `redis-server` da imagem na mesma porta, e a sessão segue, porque o CI confere com o servidor certo antes do merge (ADR-0017). Nesse caso:

- A linha de resumo diz `Redis 7.0… (STAND-IN for Valkey)` e vem seguida de duas linhas `[agora-cloud] WARNING` e `What this means`, que entram no contexto do Claude.
- O hook grava `AGORA_CLOUD_REDIS_FALLBACK=true` no `.env`. A linha é reescrita a cada execução do hook: some na sessão em que o Valkey sobe.
- O teste `the test server is Valkey 9.1 or newer, or the Redis that a cloud session declared as its stand-in` (`packages/domain/src/platform/redis.int.test.ts`) **não é pulado**. Sem a variável, ele exige `server_name:valkey` e versão 9.1 ou mais nova. Com a variável, ele confere a própria declaração: falha se o servidor for o Valkey, porque a variável ficou velha. O teste da abertura de conexão, no mesmo arquivo, espera nesse caso as duas recusas do Redis 7.0 a `CLIENT SETINFO`, que só existe do 7.2 em diante. Os demais testes rodam iguais.
- A variável só é aceita dentro de uma sessão na nuvem (`CLAUDE_CODE_REMOTE=true` no ambiente da própria sessão, nunca vindo do `.env`). Em qualquer outro lugar, no GitHub Actions ou numa máquina local, `tests/global-setup.ts` falha antes de qualquer teste e diz para removê-la. Quando ela está ativa, a execução dos testes imprime um aviso de que o servidor é o Redis de reserva.
- O risco é o de todo servidor substituto: um comando mais novo que o Redis 7.0 falha na sessão e passa no CI, e o contrário. O aviso manda o agente não mudar o código para agradar ao servidor de reserva e contar ao usuário que os testes rodaram nele.

Para tentar o Valkey de novo na mesma sessão: `service redis-server stop` (ou `redis-cli shutdown nosave`) e `bash scripts/cloud/session-start.sh`. Enquanto algo responder na porta, o hook usa o que encontrou e só diz qual servidor é.

## Limites que valem saber

- A VM tem cerca de 4 vCPUs, 16 GB de RAM e 30 GB de disco. [Resource limits](https://code.claude.com/docs/en/cloud-environments#resource-limits)
- Um comando do Claude espera 2 minutos por padrão e até 10 se ele pedir; o hook `SessionStart` é cancelado em 600 segundos, e a saída de um hook cancelado se perde. Por isso o nosso dá tempo limite a cada comando e para em 570 segundos, a tempo de imprimir a falha. [Time limits](https://code.claude.com/docs/en/cloud-environments#time-limits)
- Depois de alguns minutos parada, a VM é pausada e pode ser recolhida. Ao voltar, o hook roda de novo e sobe os serviços; processos em segundo plano se perdem. [Environment expired](https://code.claude.com/docs/en/claude-code-on-the-web#environment-expired)
- A sessão conta no limite de uso do plano, sem cobrança separada pela VM. [Claude Code in the cloud](https://code.claude.com/docs/en/claude-code-on-the-web)

## O que não foi possível verificar daqui

Os scripts foram testados num contêiner `ubuntu:24.04` com Node 22, PostgreSQL 16 e Redis 7.0 como root, não numa sessão real. Os dois caminhos do servidor de chave-valor foram exercitados assim: sem Docker (em 43 segundos, 30 deles esperando o Docker, sobe o Redis 7.0.15 de reserva com o aviso, e os oito testes de `redis.int.test.ts` passam com a declaração) e com o Docker da máquina hospedeira (sobe o Valkey 9.1.2 em 18 segundos, sem a variável, e os mesmos testes passam). Só a primeira sessão de teste confirma:

- Que o hook do repositório roda sem pedir aprovação e que a linha `[agora-cloud]` chega ao Claude.
- Que `service postgresql start` e `service redis-server start` funcionam na VM como no contêiner (no contêiner o init do Redis falhou e o script subiu o `redis-server` direto; esse desvio fica no script).
- Que `nodejs.org` e `registry.npmjs.org` respondem através do proxy de segurança da nuvem para `curl` e `npm`, e onde a interface mostra a saída de um setup script que falha.
- Que, ao retomar depois da pausa, o hook roda de novo e os serviços voltam (no contêiner, com Postgres e Redis mortos, o hook os subiu de novo em 4 segundos).
- Que o `PATH` gravado em `CLAUDE_ENV_FILE` vale para os comandos do Claude.
- Que `.claude/skills`, sendo um link para a pasta inteira, é seguido (a documentação só cita link por skill).
- Que os testes de `scripts/supervise.test.mjs` passam: eles exigem que o processo 1 da VM recolha processos órfãos (num contêiner sem `--init` eles falham).
- O modo `compose` e o Valkey do modo padrão: o Docker da VM não foi exercitado. Se ele não iniciar, ou se o Docker Hub não responder pelo proxy, o modo padrão cai no Redis de reserva e toda sessão custa os 30 segundos de espera pelo Docker.
- O diretório em que o setup script roda e se o clone já existe nessa hora; por isso ele é autossuficiente e o `bun install` fica no hook.
- Criar ou editar o ambiente pelo celular, e o texto exato dos botões no app.
