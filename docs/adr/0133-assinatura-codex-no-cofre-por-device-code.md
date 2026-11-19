# ADR-0133: A assinatura do ChatGPT (Codex) de um workspace é uma credencial do cofre, conectada por device code e renovada pelo cofre; só o Run Worker lê o access token

Status: proposta
Data: 2026-11-19
Origem: #1165, fatia 2 do #1071. Respostas às perguntas do plano em 2026-11-18 (C1, só Codex, S1 device code), dadas pelo orquestrador por delegação do fundador. Emenda o ADR-0043 (novo provedor e novo fluxo no cofre) e prepara a substituição do ADR-0076, que acontece na fatia 4.

## Contexto

Hoje a credencial da assinatura é uma só para o ambiente: semente em variável do Run Worker e arquivo num volume, renovada pelo pi dentro do worker, com uma réplica só (ADR-0076). O #1071 pede uma credencial por workspace, conectada pela tela. O cofre já guarda e renova os tokens OAuth das Connections (ADR-0043), com a trava por credencial, a regra de `superseded` e o `invalid_grant` que marca `invalid`.

## Decisão

- **Provedor `openai_codex` no cofre.** A assinatura é uma credencial como as outras: tokens selados com o workspace e a Connection como dado associado, conta conectada nos metadados (id da conta do ChatGPT, lido do claim do access token, e o e-mail, do id token). O lado da API dá o `connection_id` da conexão de assinatura do workspace (fatia 3).
- **Device code, pelo cofre.** A API pede o início (`/v1/subscriptions/device-authorization`); o cofre pede o código ao provedor, guarda o id do dispositivo selado (`device_authorization`) e devolve o endereço de verificação, o código de uso único, o intervalo e a validade (15 minutos, como o CLI). A cada consulta da API (`…/poll`), o cofre pergunta ao provedor no máximo uma vez, nunca antes do intervalo (`slow_down` soma 5 s), com a linha do fluxo travada. Aprovado, ele troca o código pelo par de tokens e grava a credencial na mesma transação que encerra o fluxo; um fluxo conecta uma vez. Negado ou vencido, o fluxo termina sem credencial e não é perguntado de novo.
- **Cliente público do CLI, ligado por configuração.** O provedor só existe com `CREDENTIALS_OPENAI_CODEX_CLIENT_ID`; o endereço base (`CREDENTIALS_OPENAI_CODEX_BASE_URL`, padrão `https://auth.openai.com`) aponta para o provedor falso nos testes. É o mesmo cliente que o pi já usa no worker (ADR-0076); o risco contratual de usá-lo no servidor foi aceito na resposta de 2026-11-18.
- **Renovação pelo caminho existente.** O access token perto do fim é renovado antes de ser entregue, sob a trava da credencial, com o cliente público e sem segredo. O provedor gira o refresh token, e só uma renovação acontece para leitores simultâneos. `invalid_grant` marca a credencial `invalid`.
- **Quem lê o quê.** Só a API inicia e consulta o fluxo e lê os metadados. Só o Run Worker lê o access token do `openai_codex`; os Connectors não. Ninguém lê o refresh token, que não sai do cofre.
- **Sem segredo na telemetria.** O id do dispositivo, o código de autorização, o verifier e os tokens não aparecem em log, span nem métrica. As linhas `device authorization started` e `device authorization finished` levam o id do fluxo e o resultado; o contador de renovações ganha `provider=openai_codex`.

## Alternativas rejeitadas

- **O worker renova com o pi e grava de volta no cofre (C2)**: o refresh token sairia do cofre, contra o ADR-0043.
- **Tabela cifrada no banco da API (C3)**: contra o ADR-0043 e o ADR-0004.
- **Colar o JSON do `pi login` (S3)**: exige terminal, e é a solução de hoje com uma tela por cima.
- **Consultar o provedor em segundo plano no cofre**: um laço por fluxo, que precisaria de agendamento e sobreviver a reinícios; a consulta puxada pela tela é suficiente e já respeita o intervalo.
- **Anthropic na mesma fatia**: fora, pela resposta de 2026-11-18.

## Consequências

- Nada muda para quem usa o produto nesta fatia: a tela entra na fatia 3, e o Run passa a ler do cofre na fatia 4, quando o ADR-0076 é substituído. O caminho por variável de ambiente continua valendo no staging até lá.
- Depender de um endpoint não documentado da OpenAI: se o fluxo mudar, o início ou a consulta respondem `provider_unavailable`, e a credencial guardada continua valendo até o fim do access token.
- Reabre esta decisão: a OpenAI publicar um fluxo oficial para servidores, ou recusar o cliente do CLI fora dele.

## Como é conferido

`rust/crates/credentials/tests/codex.rs` (fluxo de ponta a ponta, repetição, negado, vencido, intervalo e `slow_down`, isolamento entre workspaces, permissões, renovação simultânea, `invalid_grant`, cofre sem o cliente), `tests/codex_telemetry.rs` (canário em log, span e métrica; contador por provedor) e os testes de unidade de `policy.rs` e `codex.rs`.
