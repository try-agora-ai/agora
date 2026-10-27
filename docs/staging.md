# Staging no Railway

O `staging` é o ambiente em que os fundadores fazem QA antes da produção (#141). Fica no projeto `agora` do Railway, em US East (Virginia), o destino de produção do [ADR-0021](adr/0021-railway-production-hosting.md), e responde em `https://staging.tryagora.ai`. Este roteiro diz como o ambiente é montado e como operá-lo. Os fatos do Railway foram conferidos na documentação oficial em 2026-10-15; as fontes estão em [`research/railway-hosting.md`](research/railway-hosting.md).

O código não sabe que roda no Railway (ADR-0021): nada em `apps/`, `packages/` ou `rust/` menciona o fornecedor, e o repositório não tem arquivo de configuração dele. Tudo o que é do Railway mora no próprio Railway e neste documento. Se um dia a configuração virar código, ela entra fora de `apps/` e `packages/`, com a decisão registrada no pull request.

## Peças

| Serviço | Origem | Domínio público | Dorme sem uso |
| --- | --- | --- | --- |
| `web` | Este repositório, `apps/web/Dockerfile` | Sim: `staging.tryagora.ai`, porta 8080 | Sim |
| `api` | Este repositório, `apps/api/Dockerfile` | Não: a web encaminha `/api` pela rede privada | Sim, se o Railway conseguir (ver "Dormir") |
| `Postgres` | Template oficial do Railway, PostgreSQL 18 | Não | Não |
| `valkey` | Imagem `valkey/valkey:9.1` com volume em `/data` (ADR-0017) | Não | Não |

O Run Worker entra no mesmo ambiente quando a #18 trouxer a imagem dele, conectado ao Temporal Cloud.

Os bancos não dormem: o Railway trata o sono deles como "melhor esforço", há relatos de Postgres que não acorda, e um banco que não acorda derruba o ambiente inteiro.

## Build e deploy

- **Imagem por serviço, contexto na raiz.** Os Dockerfiles constroem a partir da raiz do repositório. Em `web` e `api`, o Root Directory fica `/` e a variável de serviço `RAILWAY_DOCKERFILE_PATH` aponta o Dockerfile: `apps/web/Dockerfile` e `apps/api/Dockerfile`.
- **Origem:** o repositório no GitHub, branch `development`, com "Wait for CI" ligado. O workflow `CI` roda em `push` para `development`; o Railway só publica o commit que passou nele.
- **Watch paths** (opcional, para não reconstruir à toa): `web` observa `apps/web/**`, `packages/contracts/**`, `apps/api/**` (a web compila contra o tipo da API), `package.json` e `bun.lock`; `api` observa `apps/api/**`, `packages/**`, `package.json` e `bun.lock`.
- **Migrations antes de cada deploy da API.** O Pre-deploy Command do serviço `api` é `node dist/migrate.mjs`, o comando de migrations embutido na imagem (`MIGRATIONS_DIR` já vem dela). Ele roda num contêiner à parte, com as variáveis e a rede privada do serviço, entre o build e a troca de versão. Se falhar, a versão nova não sobe e a anterior continua no ar. Rodar duas vezes não faz nada (ADR-0003). O comando não cria o banco (#28): se `agora_api` não existir, ele sai com código 1 e o log mostra `migrations refused to run` com o nome do banco; crie-o como no passo 2 de "Montar do zero" e faça "Redeploy". Não acrescente `--create-database` ao Pre-deploy Command: com ele, um nome errado em `API_DATABASE_URL` criaria um banco vazio e a API subiria sem dado nenhum. O comando também sai com código 1, com `migrations refused to run` e o arquivo no log, sem aplicar nada (#29), quando a pasta da imagem e a tabela `agora_migrations` não combinam: uma migration pendente com nome anterior à última aplicada, uma aplicada que não está mais na imagem, um arquivo aplicado que foi editado, ou nenhum `.sql` em `MIGRATIONS_DIR`. Nenhum desses casos se resolve com "Redeploy": corrija o arquivo no repositório (README, seção "Migrations") e publique de novo.

## Variáveis

Só os nomes. Os valores ficam nas variáveis do Railway e em lugar nenhum do repositório. `${{…}}` é a referência do Railway a outro serviço.

| Serviço | Variável | Valor |
| --- | --- | --- |
| `api` | `API_DATABASE_URL` | URL do Postgres apontando para o banco `agora_api` (ver "Montar do zero") |
| `api` | `REDIS_URL` | `redis://default:<senha>@${{valkey.RAILWAY_PRIVATE_DOMAIN}}:6379` |
| `api` | `BETTER_AUTH_URL` | `https://staging.tryagora.ai/api/auth` |
| `api` | `BETTER_AUTH_SECRET` | Gerado só para o staging: `openssl rand -base64 32` |
| `api` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Clients próprios do staging, com os retornos `https://staging.tryagora.ai/api/auth/callback/google` e `…/callback/microsoft` |
| `api` | `NODE_ENV` | `production` (a imagem já define; `staging` impede a partida) |
| `api` | `RESEND_API_KEY` | Chave do Resend só de envio ("Sending access"), restrita ao domínio `tryagora.ai`. Sem ela a API não sobe (ADR-0032) |
| `api` | `RESEND_FROM` | `Ágora <no-reply@tryagora.ai>` |
| `api` | `PORT`, `HOST` | Não definir: `3000` e `::`, que escuta em IPv6 e IPv4 |
| `api` | `RAILWAY_DOCKERFILE_PATH` | `apps/api/Dockerfile` |
| `api` | `OTEL_EXPORTER_OTLP_ENDPOINT` | Endpoint OTLP da stack do Grafana Cloud (`https://otlp-gateway-<região>.grafana.net/otlp`), do tile "OpenTelemetry" do portal (ADR-0033). Sem ela, nada é enviado |
| `api` | `OTEL_EXPORTER_OTLP_HEADERS` | `Authorization=Basic <instance id:token em base64>`, do mesmo tile; o token só com permissão de escrita |
| `api` | `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES` | `agora-api` e `deployment.environment.name=staging` |
| `web` | `API_ORIGIN` | `http://${{api.RAILWAY_PRIVATE_DOMAIN}}:3000` |
| `web` | `NGINX_RESOLVER` | `[fd12::10]`, o DNS da rede privada |
| `web` | `PORT` | Não definir: `8080`, a porta do domínio público |
| `web` | `RAILWAY_DOCKERFILE_PATH` | `apps/web/Dockerfile` |
| `valkey` | `VALKEY_PASSWORD` | Gerada só para o staging |

As chaves da OpenAI e do Temporal Cloud entram nas variáveis da `api` (e do Run Worker) quando o código que as lê entrar, com os nomes que a issue de cada um definir. O Run Worker, quando for implantado, usa as mesmas quatro variáveis `OTEL_*` da `api`, com `OTEL_SERVICE_NAME=agora-run-worker`.

### Domínio de envio no Resend

O domínio `tryagora.ai` já está verificado. Para verificar outro (ou de novo, se o Resend acusar falha):

1. Em resend.com/domains, "Add domain" com o domínio e a região mais perto das pessoas.
2. No DNS do domínio, criar os registros que o Resend mostra: o TXT de DKIM (`resend._domainkey`), e o MX e o TXT de SPF do subdomínio de retorno (`send`). Um DMARC (`_dmarc`, `v=DMARC1; p=none;`) ajuda a entrega.
3. "Verify DNS records" e esperar o estado `Verified`. O remetente de `RESEND_FROM` precisa estar nesse domínio, senão o Resend recusa com 403 e o log mostra `email send failed` com `errorCode` `HTTP_403`.
4. Em resend.com/api-keys, criar a chave com "Sending access" restrita ao domínio, e pôr em `RESEND_API_KEY`.

Para conferir: convidar um endereço próprio em Members; o email chega, e o log da API mostra `email sent` com `kind` `invite`, sem o endereço.

### Por que `NGINX_RESOLVER`

O nginx resolve o nome de um `proxy_pass` uma vez só, ao subir. Depois de um redeploy, a API pode ganhar outro endereço na rede privada, e a web continuaria chamando o antigo até ser reiniciada. Por isso o destino fica numa variável do nginx e ele pergunta de novo ao `resolver` a cada 10 s. O endereço do DNS vem de `NGINX_RESOLVER` para a imagem não depender do Railway: `127.0.0.11` numa rede do Docker (é o que o `scripts/smoke-images.sh` usa), `[fd12::10]` na rede privada do Railway. O Railway não promete que esse endereço nunca muda: se a web passar a responder 502 em `/api` depois de um deploy, confira o DNS interno na documentação de Private Networking. O 502 aparece no log da web como uma linha JSON com `"status":502` e o `upstream_status` e o `upstream_addr` da tentativa; a falha de conexão fica abaixo do nível `crit` do `error_log` (#321). Erros `crit`, como um diretório temporário sem permissão, chegam ao stderr só com a mensagem do nginx: eles vão por syslog a uma porta UDP local do container, e `apps/web/error-log-filter.sh` corta o IP do cliente, a requisição com a query, o Host e o Referer que o nginx acrescenta (ADR-0014). Nenhum arquivo os guarda; se o leitor ou o stderr ficarem lentos, erros se perdem, e o nginx não trava nem o número de processos cresce. Se o leitor (`socat`), o filtro ou o nginx morrer, o container sai com erro, e a política de reinício do serviço o sobe de novo (no Railway, por padrão, reiniciar em caso de falha).

O cache do resolver é de cada worker, e só é renovado no próximo pedido depois de vencer: não há uma consulta periódica compartilhada. Um primeiro 200 no IP novo pode vir de um worker sem cache enquanto outro ainda usa o IP antigo (#552). Por isso, depois de a API nova estar saudável e de terminarem os pedidos antigos, o smoke lê o `valid` de `nginx -T` e observa o `Date` das respostas estáticas até ultrapassar essa validade, inclusive o segundo do vencimento. Só então confere a API, sem retry de 502. A regressão mantém conexões presas a quatro workers, troca o IP e verifica pedidos posteriores também após uma segunda expiração. O `resolver` e o `proxy_pass` com variável continuam comuns a todos os caminhos da API, inclusive SSE; essa configuração já existia antes da compressão do PR #491.

## Valkey

Não há template oficial. O serviço `valkey` usa a imagem `valkey/valkey:9.1`, um volume montado em `/data` e este Start Command, que exige senha e grava em disco:

```sh
/bin/sh -c 'exec docker-entrypoint.sh valkey-server --requirepass "$VALKEY_PASSWORD" --appendonly yes --dir /data'
```

Não acrescente `--bind`. Sem arquivo de configuração, o Valkey já escuta em IPv4 e IPv6, que é o que a rede privada precisa. E um `--bind * -::*` sem aspas dentro do `sh -c` é expandido pelo shell: o `*` vira a lista de arquivos do diretório atual, que é `/data`. No primeiro início o diretório está vazio e tudo funciona; depois que o Valkey cria o `appendonlydir`, o reinício seguinte tenta escutar em `appendonlydir:6379` e o serviço encerra com código 1. As aspas simples em volta do comando deixam a senha para o `sh` de dentro do contêiner expandir, entre aspas duplas.

## Dormir

O "Serverless" do Railway fica ligado em `web` e `api`, e desligado em `Postgres` e `valkey`. Um serviço dorme depois de alguns minutos sem enviar pacotes para fora, e acorda com o primeiro pedido que chega pela rede privada ou pelo domínio; esse primeiro pedido pode receber 502 enquanto o contêiner sobe.

A `web` não abre conexão sozinha e dorme. A `api` mantém conexões abertas com o Postgres e com o Valkey, e o cliente do Valkey liga o keepalive de TCP; um stream SSE aberto também a mantém acordada. Se a `api` não aparecer dormindo depois do período sem uso, é isso: o ajuste (fechar conexões ociosas) é uma mudança de código, que vira issue própria.

## Domínio e TLS

1. No serviço `web`, crie o domínio `staging.tryagora.ai` na porta 8080. O Railway mostra um `CNAME` e um `TXT` de verificação; os dois são necessários.
2. No Cloudflare, na zona `tryagora.ai`, crie o `CNAME staging` com o proxy ligado e o `TXT` como o Railway pediu.
3. Modo SSL/TLS da zona: **Full**, não "Full (strict)".

O stream da Room atravessa dois proxies. O Railway encerra uma requisição depois de 15 minutos, ou de 5 minutos sem dados; o Cloudflare, depois de 100 a 125 s sem dados. O batimento de 15 s da #13 mantém os dois abertos, o servidor encerra o stream aos 10 minutos e o navegador reconecta pelo último `seq`. As respostas do stream saem com `Cache-Control: no-cache, no-transform`, para o Cloudflare não comprimir nem segurar eventos.

**Acesso só dos fundadores (decisão do fundador, pendente).** A recomendação da issue é o Cloudflare Access na frente de `staging.tryagora.ai`, com uma política pelo email dos fundadores e sessão longa; não exige código no Ágora. Um retorno que um servidor externo chama direto (não o navegador) precisaria de um aplicativo de Bypass no Access.

## Operação

Os comandos usam a CLI do Railway logada no projeto `agora`; tudo também está no painel.

| Tarefa | Como |
| --- | --- |
| Ver logs | Painel do serviço, aba Logs, ou `railway logs --service api --environment staging`. A API escreve uma linha JSON por evento, com `x-request-id`; o conteúdo das Rooms não vai para os logs. |
| Rodar uma migration à mão | Normalmente não precisa: o Pre-deploy Command roda em todo deploy da `api`, e "Redeploy" no painel roda de novo. À mão: `railway ssh --service api --environment staging` e, no contêiner, `node dist/migrate.mjs`. |
| Desligar | Nos serviços `web` e `api`, "Remove" no deployment ativo (ou `railway down --service <serviço> --environment staging`). Os bancos ficam de pé, com os dados. Para parar de pagar pelos bancos também, remova os deployments deles; o volume continua. |
| Religar | "Redeploy" no último deployment de cada serviço, na ordem `Postgres`, `valkey`, `api`, `web` (ou `railway redeploy --service <serviço> --environment staging`). |
| Restaurar o banco | O staging não tem PITR (fica para a produção). Restaure um backup do volume do `Postgres` pela aba Backups do serviço (o Railway troca o volume e reinicia o banco) e faça "Redeploy" da `api` para ela reabrir as conexões. Para levar um dump: `pg_dump` contra a URL pública temporária do Postgres e `pg_restore --clean` no banco `agora_api`. |

## Montar do zero

A ordem que o ambiente foi montado, para refazer ou criar outro igual:

1. Projeto `agora`, ambiente `staging`, região US East.
2. `Postgres` pelo template oficial. Uma vez, crie o banco da API (ADR-0004: um banco por serviço): `CREATE DATABASE agora_api;`, pelo Data do serviço no painel ou com `psql` na URL do Postgres. O Pre-deploy Command da `api` não cria o banco e falha até ele existir.
3. `valkey` com a imagem, o volume e o Start Command acima.
4. `api` e `web` a partir do repositório, com as variáveis da tabela e o Pre-deploy Command da `api`. Instalar o app do Railway no GitHub é um passo único pelo navegador.
5. Domínio da `web` e registros no Cloudflare.
6. Serverless em `web` e `api`.

Conferência: `curl -I https://staging.tryagora.ai/` responde 200 com os cabeçalhos de segurança da #32, e `curl https://staging.tryagora.ai/api/health` responde `{"status":"ok",…}`.
