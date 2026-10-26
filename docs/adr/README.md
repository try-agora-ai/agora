# Decisões de arquitetura (ADR)

Cada arquivo desta pasta registra uma decisão sobre como o código é construído: o que foi escolhido, o que foi rejeitado e por quê. O código mostra o que existe; só o ADR mostra o que foi descartado. Decisão que muda o que o usuário vê, pode ou paga é de produto e não entra aqui.

## Regras

- **Uma decisão por arquivo, em uma página**, no formato de [`0000-modelo.md`](0000-modelo.md).
- **Numeração:** quatro dígitos, em sequência, sem reaproveitar número. O arquivo chama-se `NNNN-titulo-curto.md`. O próximo número livre é o maior do índice mais um.
- **Quem aprova: o fundador.** O agente propõe o ADR com `Status: proposta` no mesmo pull request que aplica a decisão. Com a aprovação do fundador no pull request, o status vira `aceita`, com a data, antes do merge.
- **ADR aceita vale como regra.** Se uma tarefa pedir o contrário, pare e proponha mudar a tarefa ou a decisão; não contorne.
- **ADR aceita não é editada.** Só a linha `Status` muda. Para mudar a decisão, escreva um ADR novo. Por isso o `bun run check:glossary` só confere os ADRs com `Status: proposta` (`docs/GLOSSARY.md`, "Como a checagem funciona").
- **Decisão que continua valendo, com um fato alterado por outro ADR:** a linha `Status` do antigo ganha uma nota curta que aponta para o novo (`aceita; <o que mudou> (ADR-MMMM)`). O texto não muda e o índice continua mostrando `aceita`.
- **Substituição nas duas pontas, no mesmo pull request:** o ADR novo traz `Substitui: ADR-KKKK`, e a linha `Status` do antigo passa a `substituída por ADR-MMMM`. Atualize também o índice abaixo.
- **Diga a verdade sobre o código.** A seção "Como é conferido" nomeia o teste, a regra de lint ou o check que impõe a decisão. Se a decisão ainda não está no código, ela diz isso.

O índice é mantido à mão. `bun run check:docs` falha se um ADR ficar fora dele ou se uma linha apontar para arquivo que não existe; o título, o status e a data são conferidos na revisão do pull request.

## Índice

| Nº | Decisão | Status | Data |
| --- | --- | --- | --- |
| [0001](0001-node-24-e-hono.md) | Node.js 24 como runtime e Hono como framework da API | aceita | 2026-10-10 |
| [0002](0002-contratos-em-zod-com-cliente-tipado.md) | Contratos em Zod num pacote compartilhado, com cliente tipado | aceita | 2026-10-10 |
| [0003](0003-drizzle-e-migrations-sql.md) | Drizzle para o Postgres, com migrations em SQL e aplicador próprio | aceita | 2026-10-10 |
| [0004](0004-um-banco-por-servico.md) | Um banco por serviço | aceita | 2026-10-10 |
| [0005](0005-tempo-real-por-sse-e-http.md) | Tempo real por SSE para receber e HTTP para enviar | aceita | 2026-10-10 |
| [0006](0006-repositorio-unico-pnpm-e-cargo.md) | Repositório único, com pnpm e Cargo | substituída por ADR-0019 | 2026-10-10 |
| [0007](0007-testes-com-postgres-e-redis-reais.md) | Testes em Vitest com Postgres e Redis reais | aceita | 2026-10-10 |
| [0008](0008-biome-e-fronteiras-entre-pacotes.md) | Biome para lint e formatação, e fronteiras entre pacotes impostas por ferramenta | aceita | 2026-10-10 |
| [0009](0009-dominio-compartilhado-e-contexto-explicito.md) | Domínio compartilhado por API e worker, com transação e contexto de autenticação explícitos | aceita | 2026-10-10 |
| [0010](0010-seq-da-room-por-trava-e-contador.md) | Número de sequência da Room por trava da linha e contador | aceita | 2026-10-10 |
| [0011](0011-erros-como-resultado-e-rfc-9457.md) | Erros como resultado em objeto simples no domínio e RFC 9457 na API | aceita | 2026-10-10 |
| [0012](0012-rust-so-no-nucleo-de-dados-e-no-cofre.md) | Rust só no núcleo de dados e no cofre de credenciais, derivados da Dust | aceita | 2026-10-07 |
| [0013](0013-identificadores-com-prefixo.md) | Identificadores com prefixo legível na borda e ordenados pelo tempo no banco | aceita | 2026-10-11 |
| [0014](0014-telemetria-em-opentelemetry.md) | Telemetria em OpenTelemetry, com uma só ferramenta e sem texto de mensagens | aceita | 2026-10-11 |
| [0015](0015-padroes-de-codigo-e-verificacoes.md) | Padrões de código impostos por verificações que falham, e código em inglês | aceita | 2026-10-11 |
| [0016](0016-modelo-de-branches-development-e-main.md) | Modelo de branches: development e main | aceita | 2026-10-11 |
| [0017](0017-valkey-no-lugar-do-redis.md) | Valkey no lugar do Redis, com o mesmo cliente | aceita | 2026-10-11 |
| [0018](0018-skills-em-ingles-ou-portugues.md) | Skills podem ser escritas em inglês ou em português | aceita | 2026-10-14 |
| [0019](0019-bun-gerenciador-de-pacotes-e-bundler.md) | Bun como gerenciador de pacotes e bundler; Node continua o runtime | aceita | 2026-10-15 |
| [0020](0020-better-auth-no-lugar-do-workos.md) | O login roda no nosso backend com o Better Auth, e o workspace é o plugin organization | aceita; entrada sem provedor em desenvolvimento (ADR-0027) | 2026-10-15 |
| [0021](0021-railway-production-hosting.md) | A produção roda no Railway, com imagens portáteis | proposta | 2026-10-15 |
| [0022](0022-figma-como-fonte-do-design.md) | O Figma é a fonte do design e o Code Connect liga componentes ao código | substituída por ADR-0065 | 2026-10-15 |
| [0023](0023-code-connect-suspenso-no-plano-pro.md) | O Code Connect fica suspenso no plano Pro, e o nome liga o componente do Figma ao do código | substituída por ADR-0065 | 2026-10-15 |
| [0024](0024-exclusao-logica-em-todo-dado-de-produto.md) | Dado de produto nunca é apagado do Postgres: a remoção marca a linha e as leituras filtram as ativas | aceita | 2026-10-15 |
| [0025](0025-presenca-e-digitando-efemeros-no-valkey.md) | Presença e "digitando" são efêmeros no Valkey, renovados por HTTP e difundidos sem `id` | proposta | 2026-10-15 |
| [0026](0026-convites-e-papeis-escritos-pelo-dominio.md) | Convites e papéis do workspace são casos de uso nossos sobre as tabelas do plugin, e o banco garante o último Owner | proposta; criação do workspace pelo domínio (ADR-0029); papel suspende e devolve (ADR-0054) | 2026-10-15 |
| [0027](0027-entrada-sem-provedor-so-em-desenvolvimento.md) | Em desenvolvimento, a pessoa entra sem OAuth por um adaptador de identidade próprio, que a produção recusa | proposta | 2026-10-15 |
| [0028](0028-pen-dev-no-design-e-figma-como-doc-viva.md) | Telas novas são desenhadas e revisadas no pen.dev, e o Figma vira a documentação viva do que está em produção | substituída por ADR-0065 | 2026-10-15 |
| [0029](0029-workspace-criado-pelo-dominio-com-a-room-padrao.md) | O workspace é criado por um caso de uso nosso, junto com a Room padrão, e o aceite do convite põe a pessoa nela na mesma transação | aceita | 2026-10-16 |
| [0030](0030-reenvio-de-event-id-so-para-o-mesmo-autor-e-operacao.md) | O reenvio de um `event_id` só devolve o evento gravado a quem ainda pode fazer a operação, sendo do mesmo autor e do mesmo tipo | aceita | 2026-10-16 |
| [0031](0031-leitura-do-owner-registrada-no-log-de-auditoria.md) | O Owner lê toda Room com o papel lido a cada leitura, e cada abertura vai a um log de auditoria só de inserções, uma por janela | proposta | 2026-10-16 |
| [0032](0032-emails-pelo-resend-por-http.md) | Os emails saem pelo Resend, chamado por HTTP atrás da porta Mailer, e a produção não sobe sem a chave | proposta | 2026-10-16 |
| [0033](0033-otlp-direto-para-o-grafana-cloud.md) | Os serviços enviam traces e logs direto ao Grafana Cloud por OTLP/HTTP, sem coletor, por um pacote único de telemetria | proposta | 2026-10-16 |
| [0034](0034-fila-de-runs-por-agent-e-room-no-temporal.md) | Todo run entra por uma fila do agent na Room, que é um workflow do Temporal e inicia o run com o id dele | proposta; emendada (ADR-0066) | 2026-10-16 |
| [0035](0035-resposta-do-run-postada-com-o-done-e-escrita-efemera.md) | A resposta do run fica retida no workflow e entra na Room com o done, numa transação, e a indicação de escrita é efêmera e renovada pelo heartbeat | proposta; emendada (ADR-0054, ADR-0056, ADR-0068, ADR-0069) | 2026-10-16 |
| [0036](0036-limites-e-falhas-do-run-sem-post-e-linha-ate-dispensar.md) | O run conta o que gastou nos detalhes do heartbeat, para antes da chamada seguinte ao modelo e termina sem postar, e a Room mostra a linha até alguém dispensar | proposta; emendada (ADR-0040, ADR-0069) | 2026-10-16 |
| [0037](0037-desfechos-do-run-cancelado-stream-inativo-e-uso-desconhecido.md) | O run cancelado posta o parcial com um aviso fixo ou nada e termina `cancelled`, o stream sem eventos é abortado e repetido, e o uso de uma chamada abortada fica desconhecido | proposta; emendada (ADR-0040) | 2026-10-16 |
| [0038](0038-registro-do-run-metricas-e-id-do-run-na-telemetria.md) | O run guarda o que gastou na própria linha ao fim de cada tentativa, e a telemetria leva o id do run em todo span e as métricas dos runs | proposta | 2026-10-16 |
| [0039](0039-checks-fecham-troca-de-pacote-desvio-de-fronteira-e-colunas-obrigatorias.md) | Os checks barram a troca de pacote pelo catálogo e por `overrides`, o módulo que sai de `modules/` por outro caminho e a coluna obrigatória com tipo ou nulidade errados | proposta | 2026-10-17 |
| [0040](0040-try-again-no-run-que-falhou-e-motivo-fora-da-room.md) | O run que falhou ou parou num limite mostra "couldn't respond", com uma frase por limite e Try again, que lança um run novo uma vez só, e o motivo técnico sai da Room | proposta; emendada (ADR-0056) | 2026-10-17 |
| [0041](0041-jornadas-de-ponta-a-ponta-no-playwright-contra-o-stack-real.md) | As jornadas de ponta a ponta rodam no Playwright contra o stack real que o próprio teste sobe, com o provedor de modelos simulado na rede | proposta; emendada (#261) | 2026-10-17 |
| [0042](0042-core-em-rust-com-qdrant-filtro-obrigatorio-e-tipos-gerados.md) | O Core é um serviço axum com banco próprio, busca só densa numa collection do Qdrant por modelo, com o filtro obrigatório dentro dela, e entrega os tipos ao TypeScript por JSON Schema | proposta; emendada (ADR-0061) | 2026-10-17 |
| [0043](0043-cofre-de-credenciais-com-chave-do-ambiente-ate-a-99.md) | O cofre de credenciais é um serviço axum com banco próprio, que cifra cada token com ChaCha20-Poly1305, a chave do ambiente e o workspace e a Connection como dado associado, até a #99 | proposta; emendada (ADR-0051, ADR-0063) | 2026-10-18 |
| [0044](0044-connectors-com-banco-proprio-e-fila-de-upsert-no-temporal.md) | Os Connectors são um serviço TypeScript com banco próprio, a fila de upsert é um workflow do Temporal por documento com o payload no armazenamento de objetos, e as fontes entram por OAuth de um Owner e por varredura | proposta; emendada (ADR-0051) | 2026-10-18 |
| [0045](0045-collections-e-grants-no-modulo-library-com-a-arvore-do-core-por-uma-porta.md) | Collections e grants ficam no módulo `library` do domínio, a árvore vem do Core pela porta `LibraryIndex`, e conceder e retirar acesso gravam no `audit_entry` | proposta; emendada (ADR-0054) | 2026-10-18 |
| [0046](0046-connection-de-arquivos-no-modulo-library-e-envio-pela-api-aos-connectors.md) | A Connection fica no módulo `library`, a de arquivos nasce no primeiro envio com o data source criado fora da transação, e a API confere o arquivo e o repassa aos Connectors pela porta `LibrarySources` | proposta; emendada (ADR-0058, ADR-0061) | 2026-10-19 |
| [0047](0047-vinculo-room-collection-no-modulo-library-gravado-com-o-evento.md) | O vínculo entre Room e Collection é uma tabela do módulo `library`, gravada na transação do evento da Room, e remover uma Collection vinculada é recusado | proposta; emendada (ADR-0053) | 2026-10-19 |
| [0048](0048-busca-do-agent-por-tool-com-refs-do-servidor-e-citacoes-no-message-posted.md) | O agent busca nas Collections da Room pela tool `search_library`, cada trecho volta com uma ref do servidor, e as refs marcadas viram citações no `message.posted` | proposta; emendada (ADR-0059, ADR-0064) | 2026-10-19 |
| [0049](0049-connector-do-notion-por-http-com-lista-de-trabalho-e-estado-nos-connectors.md) | O connector do Notion lê a API pública por HTTP direto, na versão fixada, sincroniza por uma lista de trabalho no banco dos Connectors, um workflow por sync, e o estado do sync fica nos Connectors | proposta; emendada (ADR-0051) | 2026-10-19 |
| [0050](0050-connector-do-google-drive-por-http-com-pastas-tipos-e-ignorados.md) | O connector do Google Drive lê a Drive API v3 e a Sheets API v4 por HTTP direto, sincroniza pastas e drives compartilhados pela mesma forma do Notion, numa lista de trabalho própria, e conta os arquivos ignorados por motivo | proposta; emendada (ADR-0051, ADR-0058) | 2026-10-19 |
| [0051](0051-connection-que-precisa-reconectar-espera-no-workflow-e-reconecta-na-mesma-credencial.md) | A Connection cuja credencial deixou de valer fica "needs reconnecting" nos Connectors, o sync espera dentro do próprio workflow, e a reconexão troca o código na credencial que a Connection já tem | proposta; emendada (ADR-0058) | 2026-10-20 |
| [0052](0052-prova-das-fontes-reais-por-formato-com-escrita-separada.md) | A prova dos connectors contra o Notion e o Drive reais é um comando fora do `verify`, que compara o formato das respostas com o dos fakes e prepara o conteúdo com credenciais de escrita só suas | proposta | 2026-10-22 |
| [0053](0053-versao-das-permissoes-na-room-e-requisito-de-entrada-calculado-na-hora.md) | A versão das permissões da Room é uma coluna da Room, sem cache no Valkey, e o requisito de entrada é calculado na hora, sob a trava da Room | proposta | 2026-10-23 |
| [0054](0054-suspensao-e-retorno-na-transacao-do-grant.md) | A suspensão e o retorno de um membro acontecem na transação do grant, sem outbox nem job, o stream da pessoa termina pelo próprio evento, e o run do suspenso continua | proposta; emendada (ADR-0062) | 2026-10-23 |
| [0055](0055-mudanca-com-cookie-so-da-origem-do-app.md) | Toda mudança que chega à API com cookie só roda se o Origin for exatamente a origem do app | proposta | 2026-10-23 |
| [0056](0056-gate-g0-g5-versao-das-permissoes-no-run-post-por-compare-and-set-e-refeitura.md) | O run grava a versão das permissões a cada geração (G0), o post só entra com ela, por compare-and-set sob a trava da Room (G5), e a geração é refeita até 2 vezes | proposta; emendada (ADR-0060, ADR-0069) | 2026-10-23 |
| [0057](0057-output-checker-em-sombra-por-uma-porta-com-o-veredito-no-audit-entry.md) | O Output Checker roda em sombra depois do post, atrás da porta `OutputChecker`, num modelo da OpenAI, e grava só o veredito no `audit_entry` | proposta | 2026-10-23 |
| [0058](0058-detalhes-da-connection-cortados-ignorados-filhos-quem-enviou-e-desde-quando.md) | Os detalhes da Connection vêm de onde já moram: quem enviou e desde quando reconectar nos Connectors, os títulos no Core, o nome do ignorado na lista de trabalho, os filhos da fonte sob demanda e a conta recusada pelo cofre | proposta | 2026-10-23 |
| [0059](0059-gate-g1-g2-contexto-e-trechos-rotulados-com-a-origem.md) | O contexto do run e os trechos da busca são rotulados com a origem (G1 e G2), o que não tem origem compatível não chega ao modelo, e as Collections de origem ficam no run | proposta; emendada (ADR-0064, ADR-0068) | 2026-10-24 |
| [0060](0060-gate-g4-citacoes-conferidas-no-post-e-decisoes-do-gate-no-audit-entry.md) | O post confere cada citação contra os recortes vigentes da Room (G4), refaz a resposta que cita fora deles, e cada decisão do gate vai ao `audit_entry` | proposta | 2026-10-24 |
| [0061](0061-remocao-de-connection-e-arquivo-recusada-em-uso-com-o-data-source-removido-no-core.md) | Remover uma Connection ou um arquivo é recusado quando uma Room usa o conteúdo; senão a API marca e audita numa transação, e os Connectors param o sync e tiram do Core, que passa a recusar o data source removido | proposta | 2026-10-24 |
| [0062](0062-texto-escrito-antes-da-suspensao-recusado-na-escrita-pelo-seq-da-abertura.md) | A mensagem leva o `seq` da leitura da Room em que foi escrita, e a escrita a recusa se o autor foi suspenso depois dele | proposta | 2026-10-24 |
| [0063](0063-tools-por-servidor-mcp-no-modulo-library-com-o-token-no-cofre.md) | Uma Tool é um servidor MCP remoto ligado pelo Owner no módulo `library`, por uma Connection `mcp` com o token no cofre, operações classificadas pelo Owner e um cliente MCP atrás da porta `ToolServer`, com defesa contra SSRF | proposta | 2026-10-25 |
| [0064](0064-tools-no-run-filtradas-pela-room-com-leitura-no-laco-e-resultado-rotulado.md) | Um run recebe as operações das Tools da sua agent version que valem na Room, relidas a cada chamada; a leitura roda no laço com o token lido do cofre pelo Run Worker e o resultado rotulado com a origem `tool`, e a escrita não roda | proposta | 2026-10-25 |
| [0065](0065-tela-nova-validada-navegando-no-agora-design-system.md) | A tela nova é montada e aprovada, navegável, no `agora-design-system`, e o pen.dev e o Figma saem do fluxo | proposta | 2026-10-25 |
| [0066](0066-agenda-da-room-um-run-por-agent-tetos-na-transacao-da-mensagem.md) | Todo run entra pela agenda da Room, que atende um pedido por vez por agent e até 3 runs por Room, e os tetos da mensagem são conferidos na transação dela | proposta | 2026-10-25 |
| [0067](0067-markdown-do-agent-lido-em-arvore-e-renderizado-sem-html.md) | A resposta do agent é lida como Markdown numa árvore mdast e a web a renderiza nó a nó, sem HTML, com as citações lidas na mesma árvore | proposta | 2026-10-23 |
| [0068](0068-quadro-de-atividade-no-contexto-e-espera-por-run-pedido-antes.md) | Toda geração recebe o quadro de atividade da Room, e o agent espera por um run pedido antes do seu pela tool `wait_for_run`, dentro do turno do modelo, lendo o Postgres até 10 minutos | proposta; emendada (ADR-0069) | 2026-10-25 |
| [0069](0069-escrita-pede-aprovacao-na-room-o-run-espera-o-sinal-e-a-acao-roda-uma-vez.md) | A escrita de uma Tool pausa a geração e vira pedido de aprovação na Room, pelo gate; o run espera o sinal da decisão com prazo, sem prender o agent, e a ação aprovada roda uma vez, numa activity própria, por uma máquina de estados de compare-and-set | proposta | 2026-10-25 |
