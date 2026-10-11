# Ágora nas sessões na nuvem do Claude Code

Como deixar uma sessão na nuvem (claude.ai/code ou a aba Code do app do celular) pronta para instalar as dependências, subir Postgres e Redis e rodar `pnpm verify` sozinha. Toda afirmação sobre o produto da Anthropic traz o link da documentação de onde veio; o que não deu para testar daqui está na [última seção](#o-que-não-foi-possível-verificar-daqui).

## Como funciona

| Peça | Onde fica | Quando roda | O que faz |
| --- | --- | --- | --- |
| Setup script | Campo **Setup script** do ambiente (cópia de `scripts/cloud/setup.sh`) | Antes de o Claude Code iniciar; o resultado fica em cache | Instala o Node 24 em `/opt/node24` e o pnpm do `packageManager` |
| Hook `SessionStart` | `.claude/settings.json` chama `scripts/cloud/session-start.sh` | Em toda sessão, nova ou retomada | `pnpm install`, sobe Postgres e Redis, cria usuário e banco, escreve o `.env` e imprime uma linha de resumo |

Os fatos que definiram esse desenho:

- A imagem traz Node 20, 21 e 22 (o 22 no `PATH`), PostgreSQL 16, Redis 7.0 e Docker. O Ágora exige Node 24, que portanto precisa ser instalado. [Installed tools](https://code.claude.com/docs/en/cloud-environments#installed-tools)
- O setup script roda como root no Ubuntu 24.04 antes de o Claude Code iniciar. Se termina em cerca de cinco minutos, o disco vira um cache reaproveitado pelas sessões seguintes, refeito quando o script ou a rede do ambiente mudam e a cada sete dias. O cache guarda arquivos, não processos: banco iniciado no setup script não chega à sessão. [Setup scripts](https://code.claude.com/docs/en/cloud-environments#setup-scripts), [Environment caching](https://code.claude.com/docs/en/cloud-environments#environment-caching)
- Postgres e Redis vêm instalados e parados; sobem com `service postgresql start` e `service redis-server start`. [Start services](https://code.claude.com/docs/en/cloud-environments#start-services)
- O hook `SessionStart` do repositório roda em sessões locais e na nuvem, inclusive ao retomar. Na nuvem a variável `CLAUDE_CODE_REMOTE` vale `true`, e nunca na máquina local: é por ela que o script sai sem fazer nada fora da nuvem. [Setup scripts vs. SessionStart hooks](https://code.claude.com/docs/en/cloud-environments#setup-scripts-vs-sessionstart-hooks), [Install dependencies with a SessionStart hook](https://code.claude.com/docs/en/cloud-environments#install-dependencies-with-a-sessionstart-hook)
- O `PATH` com o Node 24 chega aos comandos do Claude pelo arquivo apontado por `CLAUDE_ENV_FILE`. A saída padrão de um hook `SessionStart` que termina com código 0 entra no contexto do Claude; a de um hook que falha não entra. Por isso, chamado com `--hook`, o script imprime a falha e o que fazer e sai com 0. [Hooks: SessionStart](https://code.claude.com/docs/en/hooks#sessionstart)
- A sessão começa de um clone novo do repositório: `CLAUDE.md`, os hooks de `.claude/settings.json` e `.claude/skills/` chegam; `~/.claude` e `.claude/settings.local.json` não. Os hooks do repositório só valem em sessão com um repositório só. [What carries over from your setup](https://code.claude.com/docs/en/cloud-environments#what-carries-over-from-your-setup), [Settings in cloud sessions](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions)

## Passo a passo na interface

Faça uma vez, pelo navegador. A documentação só descreve a criação e a edição de ambientes em claude.ai/code e no app Desktop. [Configure your environment](https://code.claude.com/docs/en/cloud-environments#configure-your-environment)

1. Entre em [claude.ai/code](https://claude.ai/code) e conecte o GitHub. O repositório é privado: instale o [Claude GitHub App](https://github.com/apps/claude/installations/new) na organização `try-agora-ai` com acesso a `agora`. [Connect GitHub](https://code.claude.com/docs/en/web-quickstart#connect-github)
2. Clique no ícone de nuvem com o nome do ambiente, acima da caixa de mensagem, escolha **Cloud** e depois **Add cloud environment** (ou a engrenagem do ambiente **Default** para editá-lo).
3. **Name:** `agora`.
4. **Network access:** `Trusted`. É o padrão e já libera tudo o que os scripts usam: `nodejs.org`, `registry.npmjs.org`, os repositórios do Ubuntu e o Docker Hub. Não é preciso liberar nenhum domínio a mais; `Full` não é necessário. Se um dia usar `Custom`, marque **Also include default list of common package managers**. [Access levels](https://code.claude.com/docs/en/cloud-environments#access-levels), [Default allowed domains](https://code.claude.com/docs/en/cloud-environments#default-allowed-domains)
5. **Environment variables:** deixe vazio. Nenhuma variável é obrigatória e nenhum segredo entra aqui: os valores ficam visíveis para quem usa o ambiente. A única opcional é `AGORA_CLOUD_INFRA=compose` (veja [Postgres e Redis](#postgres-e-redis-serviços-da-imagem-ou-docker-compose)). [Set environment variables](https://code.claude.com/docs/en/cloud-environments#set-environment-variables)
6. **Setup script:** cole o conteúdo inteiro de [`scripts/cloud/setup.sh`](../scripts/cloud/setup.sh). Ele não depende de outro arquivo. Se o `packageManager` mudar de versão, cole de novo (o hook corrige a versão sozinho enquanto isso).
7. Salve com **Create environment**.

## Primeira sessão de teste

Pelo navegador: em claude.ai/code, escolha o repositório `try-agora-ai/agora` e o ramo no seletor abaixo da caixa de mensagem, confira que o ambiente é `agora`, escolha o modo de permissão (**Accept edits** para o teste) e envie a mensagem abaixo. Pelo celular: o mesmo, na aba **Code** do app Claude. [Start a task](https://code.claude.com/docs/en/web-quickstart#start-a-task)

```text
Sessão de teste do ambiente da nuvem. Faça e relate cada item, sem corrigir nada:
1. Mostre a linha que começa com [agora-cloud] recebida no início da sessão.
2. Rode `node --version` e `pnpm --version`.
3. Rode `pnpm verify`.
4. Liste as skills do projeto que você enxerga (esperado: arquitetura e testes).
5. Leia a issue 32 com `gh issue view 32`; se falhar, com `gh api repos/try-agora-ai/agora/issues/32`.
6. Crie o arquivo docs/teste-nuvem.md com uma linha, faça commit e envie o ramo.
```

Depois, abra o indicador de diff (`+1 -0`) e use **Create PR** para abrir o pull request de teste; feche-o sem fazer merge. [Review and iterate](https://code.claude.com/docs/en/web-quickstart#review-and-iterate)

| Checagem | Esperado | Se falhar |
| --- | --- | --- |
| Linha `[agora-cloud]` | `No ar em Ns: Node v24…, Postgres 16… em localhost:5432, Redis 7.0… em localhost:6379` | Se vier `FALHOU`, a própria mensagem diz o comando; peça ao Claude para segui-la e rodar `bash scripts/cloud/session-start.sh`. Se não veio linha nenhuma, o hook não rodou: confira que a sessão tem um repositório só e peça o mesmo comando. |
| `node --version` | `v24.x` | Peça `bash scripts/cloud/setup.sh`. Se o download de `nodejs.org` falhar, confira o nível de rede e use a alternativa comentada no script. Se o Node 24 existe em `/opt/node24/bin` mas não no `PATH`, peça ao Claude para prefixar o `PATH`. |
| `pnpm verify` | Termina com sucesso em menos de um minuto | Leia o passo que falhou. `Postgres de teste fora do ar`: rode `bash scripts/cloud/session-start.sh`. Falha só em `scripts/supervise.test.mjs`: veja a seção final. Se a VM matar o comando por tempo, defina `BASH_DEFAULT_TIMEOUT_MS=600000` no ambiente. [Time limits](https://code.claude.com/docs/en/cloud-environments#time-limits) |
| Skills | `arquitetura` e `testes` | `.claude/skills` é um link para `.agents/skills`; se a nuvem não seguir o link, peça ao Claude para ler `.agents/skills/<nome>/SKILL.md` e abra uma issue para trocar o link por um link por skill. [Skills](https://code.claude.com/docs/en/skills) |
| `gh issue view` | **Deve falhar** com 403: o proxy do GitHub recusa GraphQL, que `gh issue` e `gh pr` usam. `gh api repos/try-agora-ai/agora/issues/32` deve funcionar | Se nem `gh api` funcionar, o Claude GitHub App não alcança o repositório: refaça o passo 1. Um `GH_TOKEN` no ambiente não resolve (recebe o mesmo 403) e seria um segredo exposto. [GitHub proxy](https://code.claude.com/docs/en/cloud-environments#github-proxy) |
| Pull request de teste | Aberto pelo botão **Create PR** | `gh pr create` falha pelo mesmo motivo. Alternativa: `gh api repos/try-agora-ai/agora/pulls -f title=… -f head=<ramo> -f base=main -f body=…`. O proxy recusa apagar ramos e enviar tags. |

## Postgres e Redis: serviços da imagem ou docker compose

O padrão (`AGORA_CLOUD_INFRA=services`) usa o PostgreSQL 16 e o Redis 7.0 da imagem: sobem em segundos e sem rede. O CI e o `compose.yaml` usam Postgres 18 e Redis 8. Hoje a suíte inteira passa nas duas combinações, mas uma migration que use algo só do Postgres 18 passaria no CI e falharia na nuvem. Nesse modo, `pnpm infra:up` e `pnpm dev` não devem ser usados: tentariam publicar as mesmas portas.

Com `AGORA_CLOUD_INFRA=compose` nas variáveis do ambiente, o hook inicia o Docker e roda `docker compose up -d --wait postgres redis`: mesmas versões do CI, e `pnpm dev` funciona. Custa baixar as imagens a cada sessão nova. [Start services](https://code.claude.com/docs/en/cloud-environments#start-services)

## Limites que valem saber

- A VM tem cerca de 4 vCPUs, 16 GB de RAM e 30 GB de disco. [Resource limits](https://code.claude.com/docs/en/cloud-environments#resource-limits)
- Um comando do Claude espera 2 minutos por padrão e até 10 se ele pedir; o hook `SessionStart` é cancelado em 600 segundos (o nosso soma no máximo 590). [Time limits](https://code.claude.com/docs/en/cloud-environments#time-limits)
- Depois de alguns minutos parada, a VM é pausada e pode ser recolhida. Ao voltar, o hook roda de novo e sobe os serviços; processos em segundo plano se perdem. [Environment expired](https://code.claude.com/docs/en/claude-code-on-the-web#environment-expired)
- A sessão conta no limite de uso do plano, sem cobrança separada pela VM. [Claude Code in the cloud](https://code.claude.com/docs/en/claude-code-on-the-web)

## O que não foi possível verificar daqui

Os scripts foram testados num contêiner `ubuntu:24.04` com Node 22, PostgreSQL 16 e Redis 7.0 como root, não numa sessão real. Só a primeira sessão de teste confirma:

- Que o hook do repositório roda sem pedir aprovação e que a linha `[agora-cloud]` chega ao Claude.
- Que `service postgresql start` e `service redis-server start` funcionam na VM como no contêiner (no contêiner o init do Redis falhou e o script subiu o `redis-server` direto; esse desvio fica no script).
- Que `nodejs.org` e `registry.npmjs.org` respondem através do proxy de segurança da nuvem para `curl` e `npm`.
- Que o `PATH` gravado em `CLAUDE_ENV_FILE` vale para os comandos do Claude.
- Que `.claude/skills`, sendo um link para a pasta inteira, é seguido (a documentação só cita link por skill).
- Que os testes de `scripts/supervise.test.mjs` passam: eles exigem que o processo 1 da VM recolha processos órfãos (num contêiner sem `--init` eles falham).
- O modo `compose`: o Docker da VM não foi exercitado, só um Docker dentro de contêiner privilegiado.
- O diretório em que o setup script roda e se o clone já existe nessa hora; por isso ele é autossuficiente e o `pnpm install` fica no hook.
- Criar ou editar o ambiente pelo celular, e o texto exato dos botões no app.
