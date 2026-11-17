# ADR-0021: A produção roda no Railway, com imagens portáteis

Status: proposta; sem o serviço do índice vetorial, que foi para o Postgres, com pgvector (ADR-0128)
Data: 2026-10-15
Origem: decisão do fundador registrada na issue #98.

## Contexto

O Ágora é uma empresa global e pode manter dados fora do Brasil. A produção inicial precisa de cobrança por consumo e pouca operação de infraestrutura. O Railway atende esse estágio; imagens portáteis permitem sair para AWS ou GCP quando custo, créditos ou escala justificarem. A [pesquisa e suas fontes](../research/railway-hosting.md) registram capacidades e limites consultados em 2026-10-15.

## Decisão

Produção no Railway, em **US East (Virginia)**. A tabela define o destino das peças conforme forem entregues; não afirma que já estão implantadas.

| Peça | Onde roda |
| --- | --- |
| Web | Railway, imagem nginx com os arquivos estáticos |
| API & Realtime | Railway, imagem Node.js 24 com Hono, HTTP e SSE |
| Run Worker e Connectors Worker | Railway; workers conectados ao Temporal Cloud |
| Core e Connection Credentials | Railway, imagens Rust; cada serviço com seu banco (ADR-0004) |
| Output Checker | Adaptador TypeScript no Railway; modelo Jev externo |
| PostgreSQL 18 | Railway, com HA e PITR habilitados na implantação; bancos separados no mesmo servidor/cluster inicialmente (ADR-0004) |
| Valkey 9.1 e Qdrant | Railway, templates da comunidade com versão conferida; sem HA gerenciada |
| Object Storage | Buckets Railway compatíveis com S3 |
| Coletor OpenTelemetry | Não há: os serviços exportam direto ao Grafana Cloud por OTLP/HTTP (ADR-0033) |
| Workflows e Upsert Queue | Temporal Cloud; payloads no Object Storage, execução dos workers no Railway |
| Sandbox & Egress Proxy (v2) | Fornecedor externo com microVM; escolha na issue que o implementar |
| Chave mestra de Connection Credentials | KMS externo; fornecedor na issue do cofre, sem presumir um KMS do Railway |

- **Portabilidade:** nenhum código de aplicação importa SDK, lê variáveis ou exige configuração específica do Railway. Imagens sobem só com variáveis de ambiente dos serviços e protocolos portáteis (HTTP, PostgreSQL, protocolo Redis/Valkey, S3 e OTLP). Endereços privados e segredos são fornecidos na implantação, sem nomes do Railway no código.
- **Rede:** comunicação interna pela rede privada do ambiente; web e API recebem tráfego público por HTTPS. Ambientes por pull request ficam separados da produção. Buckets usam seu endpoint S3, sem presumir que participam da rede privada dos serviços.
- **SSE:** o proxy encerra requisições após 5 minutos sem dados e, mesmo com tráfego, após 15 minutos. Há teto documentado de 10 mil conexões simultâneas por serviço. Heartbeat e reconexão pelo último `seq` pertencem à #13; são requisitos para a implantação, ainda não entregues aqui.
- **Operação:** HA e PITR do Postgres precisam ser habilitados, e restauração precisa ser ensaiada. Templates de Valkey/Qdrant exigem manutenção nossa. IPs estáticos de saída podem ser compartilhados e mudam com a região; não são identidade exclusiva do Ágora.

## Alternativas rejeitadas

- **AWS agora:** mais montagem e operação para o estágio inicial; continua sendo destino possível por créditos ou escala.
- **GCP agora:** mesmo custo de operação antecipada; também continua opção de migração.
- **Dados obrigatoriamente no Brasil:** não é requisito do fundador; restringiria os fornecedores sem necessidade atual. Uma exigência contratual futura reabre a escolha.

## Consequências

Menos infraestrutura própria, mas limites do proxy, manutenção dos templates e configuração de recuperação continuam sob nossa responsabilidade. A estimativa do fundador é **US$ 150–250/mês**, sem Temporal Cloud e observabilidade; não é cotação, medição nem teto aprovado. O limite de custo para rever a decisão fica a definir pelo fundador. O Sandbox e o KMS continuam pendentes; a observabilidade é o Grafana Cloud (ADR-0033).

## Como é conferido

- `bun run arch:validate` valida a visão `production` em `architecture/deployment.c4`; a correspondência com esta decisão é conferida na revisão.
- `scripts/smoke-images.sh`, no job **Container images** do CI, confere as imagens atuais de API e web fora do Railway, só com variáveis de ambiente. Workers e Rust ainda não têm imagens; a mesma prova será necessária quando existirem.
- Nenhuma dependência ou configuração Railway no código: **só revisão**, incluindo busca em `apps/`, `packages/`, `rust/` e `scripts/`; não há novo check permanente nesta issue documental.
- `bun run verify` confere as verificações existentes. O ambiente de produção e o pipeline entram em issue própria ao fim do épico 1, conforme #98.
- Limites do SSE: a #13 entregou o batimento a cada 15 segundos e o encerramento do stream pelo próprio servidor aos 10 minutos, antes do corte de 15 minutos do proxy; o cliente reconecta com o último `seq`. `realtime.sse.int.test.ts` confere os dois com tempos curtos.

## Quando rever

- Contrato exigir região não atendida, inclusive dados no Brasil.
- A carga prevista se aproximar do teto de 10 mil conexões simultâneas ou os limites de duração prejudicarem o SSE.
- Custo ultrapassar o limite mensal a definir pelo fundador; a faixa estimada não substitui esse limite.
- Créditos de AWS/GCP tornarem a migração vantajosa ou escala exigir capacidades ausentes no Railway.

## Em linguagem simples

O Ágora será hospedado no Railway, nos Estados Unidos, pagando pelo que consumir e sem montar uma equipe de infraestrutura agora. A previsão inicial é US$ 150 a 250 por mês, além de Temporal Cloud e monitoramento. Bancos, recuperação e conexões longas exigem cuidados; imagens portáteis permitem trocar de nuvem se houver exigência de região, custo alto ou créditos melhores.
