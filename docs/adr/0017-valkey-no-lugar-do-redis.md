# ADR-0017: O servidor de chave-valor é o Valkey, e o cliente continua sendo o `@redis/client`

Status: proposta
Data: 2026-10-11
Origem: decisão do fundador, sem issue, tomada antes das issues de tempo real (#13) e de presença (#15). Pull request #PR.

## Contexto

O Redis deixou a licença BSD: do 8.0 em diante é RSALv2, SSPLv1 ou AGPLv3, e o copyright é de uma empresa só, que já trocou a licença duas vezes. O Valkey é a continuação do Redis 7.2 sob BSD-3-Clause, na Linux Foundation, e fala o mesmo protocolo. AWS (inclusive São Paulo) e Google vendem Valkey 9.1 gerenciado; a AWS parou o Redis na 7.1 e cobra de 20% a 33% menos pelo Valkey. Desenvolver contra Redis 8 e produzir em Valkey seria testar contra um servidor que não é o de produção, o contrário do ADR-0007. Hoje o código só usa `PING`, `SCAN` e `DEL`: é o momento mais barato para trocar.

## Decisão

- O servidor é o Valkey, série 9.1, pela imagem oficial `valkey/valkey:9.1-alpine`, em `compose.yaml`, no CI e no teste das imagens. A tag fixa a versão menor; o patch acompanha as correções de segurança. `latest` não é usada.
- O cliente continua sendo o `@redis/client`, importado só em `packages/domain/src/platform/redis.ts` e no apoio de teste (ADR-0009).
- Toda conexão nossa abre com `maintNotifications: "disabled"`: o cliente, por padrão, envia `CLIENT MAINT_NOTIFICATIONS`, um recurso do Redis Enterprise que o Valkey recusa.
- Só entram comandos que existem no Redis 7.2, a base comum. Comando mais novo exige teste de integração contra o Valkey e uma linha neste ADR.
- Os testes rodam contra o Valkey. A única exceção é a sessão do Claude Code na nuvem que não conseguiu subir o Valkey: ela roda no Redis 7.0 da imagem e declara isso com `AGORA_CLOUD_REDIS_FALLBACK=true` (`docs/cloud.md`). No CI essa declaração é recusada.
- Onde os ADRs 0004, 0005, 0007, 0009 e 0010 dizem Redis, leia-se Valkey. As decisões deles não mudam.
- Este pull request troca só o servidor. O serviço do compose, as variáveis (`REDIS_URL`, `REDIS_PORT`, `TEST_REDIS_URL`), os arquivos e os textos de interface mantêm o nome até um pull request próprio de renomeação.

## Alternativas rejeitadas

- **Ficar no Redis 8:** a licença vira pergunta na auditoria de compras de cliente corporativo, e em AWS e Google a versão atual que se contrata é Valkey. O que o Redis 8 tem a mais (busca, JSON, séries temporais, vetores) está fora do nosso desenho: busca vetorial é do Qdrant.
- **Trocar o cliente por `@valkey/valkey-glide`:** é o cliente oficial, mas não tem instrumentação automática de OpenTelemetry. Exporta a telemetria por conta própria, fora do SDK do ADR-0014, com 1% de amostragem por padrão; traz binário nativo por plataforma e outra API. Fica como plano B.
- **Trocar o cliente por `iovalkey`:** não tem instrumentação de OpenTelemetry nenhuma e teve uma versão publicada em treze meses.
- **Valkey 8.1 ou 9.0:** a 9.1 tem a janela de segurança mais longa (até 2031-05) e é a que os provedores oferecem.

## Consequências

- O `@redis/client` não declara suporte ao Valkey: a tabela de versões dele só lista Redis. Uma versão futura pode exigir algo que o Valkey não tem. O uso do cliente fica contido em um arquivo de produção, atrás da nossa interface, e a troca por outro cliente não toca o domínio.
- A telemetria rotula as chamadas como `redis` (`db.system.name`). É só o nome.
- Não há dado a migrar: o servidor guarda só estado efêmero (ADR-0004) e sobe vazio.
- Até a renomeação, lê-se "Redis" em nomes que apontam para o Valkey.
- Fica proibido: imagem `redis:` em `compose.yaml`, no CI e em scripts; comando que não exista no Valkey 9.1.

## Como é conferido

- `packages/domain/src/platform/redis.int.test.ts`, no job "Lint, types, tests and build" do CI: lê `INFO server` e falha se o servidor não for Valkey 9.1 ou mais novo; falha se a abertura da conexão enviar comando que o servidor recusa; e exercita chave com expiração, contador entre conexões e Pub/Sub com reassinatura depois de a conexão ser derrubada.
- `tests/global-setup.ts` recusa `AGORA_CLOUD_REDIS_FALLBACK` no GitHub Actions.
- `scripts/smoke-images.sh` sobe a API contra o Valkey e espera 503 quando ele cai.
- "Só comandos do Redis 7.2" e "nenhuma imagem `redis:`": só revisão.

## Quando rever

- O `@redis/client` deixa de conectar ou de reassinar no Valkey (o teste acima falha num pull request de atualização): trocar para o `@valkey/valkey-glide`.
- O produto passa a precisar de um recurso que só o Redis 8 tem.
- Sai o Valkey 10, ou a série 9.1 se aproxima do fim da manutenção (2029-05).
- A sessão na nuvem roda no Redis de reserva com frequência: tornar o Valkey obrigatório lá.

## Em linguagem simples

O Ágora usa um servidor de memória rápida para avisar quem está numa Room de que há mensagem nova e para saber quem está online. Esse servidor era o Redis; passa a ser o Valkey, que é a continuação livre do Redis, mantida por uma fundação, e é o que a AWS e o Google vendem hoje, por menos. Para quem usa o Ágora nada muda. O custo foi este pull request pequeno, e mais um para trocar os nomes. O risco é a biblioteca de conexão, feita pela empresa do Redis, um dia deixar de funcionar com o Valkey: os testes avisam antes, e a troca da biblioteca fica contida em um arquivo.
