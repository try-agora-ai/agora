# ADR-0043: O cofre de credenciais é um serviço axum com banco próprio, que cifra cada token com ChaCha20-Poly1305, a chave do ambiente e o workspace e a Connection como dado associado, até a #99

Status: proposta
Data: 2026-10-18
Origem: #243, segundo crate do repositório. Aplica a decisão do épico #2 ("Decisões já tomadas": cofre em Rust com a chave do ambiente até a #99) e o ADR-0012.

## Contexto

As Connections do épico 2 usam uma credencial OAuth por workspace, de um Owner: access token, refresh token, validade e a conta conectada (#2). O ADR-0012 pôs a guarda dessas credenciais num serviço Rust derivado do serviço `oauth` do core da Dust, com banco próprio (ADR-0004). A #99, envelope com KMS externo, saiu da v1. A Dust cifra com ChaCha20-Poly1305, nonce aleatório e uma chave do ambiente (`OAUTH_ENCRYPTION_KEY`), mas sem dado associado: um token copiado de uma linha para outra decifra igual. Faltava decidir a forma do serviço, quem pode o quê e como o formato guardado aguenta a #99 sem migrar.

## Decisão

- **Serviço:** `rust/crates/credentials` (`agora-credentials`), com axum 0.8 e tokio, a mesma forma do Core (ADR-0042): configuração validada na partida (`src/config.rs`), todos os problemas de uma vez, pelo nome da variável e nunca pelo valor; imagem própria sobre o distroless `cc-debian12`, com `rust/` como contexto; porta 3200.
- **Banco próprio** `agora_credentials` (ADR-0004), pelo sqlx 0.8 sem macros conferidas em compilação, com as migrations do crate embutidas e aplicadas na partida. Uma tabela, `credential`: workspace, Connection, provedor (`notion` ou `google_drive`), os dois tokens cifrados em `bytea`, `key_version`, validade do access token, a conta conectada (id, nome, email) e o estado. Uma credencial em uso por Connection, por índice único parcial.
- **Estado:** `active` ou `invalid` (o provedor deixou de aceitar os tokens; a #247 marca). Retirar marca a linha com `retired` e `retired_at` (ADR-0024), e nenhuma leitura vê a linha retirada; a Connection pode guardar uma credencial nova depois.
- **Cifra:** ChaCha20-Poly1305 (crate `chacha20poly1305`), nonce aleatório de 12 bytes por valor, guardado como nonce, texto cifrado e tag, como na Dust. Diferente da Dust, o dado associado é o workspace, a Connection e o campo (`access_token` ou `refresh_token`): o valor copiado para outra linha, outra Connection ou o outro campo não decifra.
- **Chave do ambiente até a #99:** `CREDENTIALS_ENCRYPTION_KEY`, 32 bytes em 64 caracteres hexadecimais (`openssl rand -hex 32`). Sem ela, ou malformada, o serviço sai com o nome da variável e sem o valor. Cada valor guarda a versão da chave que o cifrou (`key_version`, hoje sempre 1); uma versão que o serviço não tem falha a leitura. A #99 acrescenta as versões do KMS e a recifragem sem mudar o formato.
- **API interna por HTTP**, `POST` e JSON em todas as rotas, `GET /health` aberta: guardar (`/v1/credentials`, devolve `credential_…`; o mesmo pedido repetido devolve a mesma credencial, para o chamador que perdeu a resposta por timeout, como pede o ADR-0004, e um pedido diferente para a mesma Connection recebe `credential_exists`), ler os metadados (`/metadata`, sem tokens), ler o access token (`/access-token`), substituir os tokens e a conta (`/replace`, a reconexão, que volta o estado para `active`) e retirar (`/retire`). Erros RFC 9457 com `code` de lista fechada (ADR-0011): `credential_not_found` também para a credencial de outro workspace, `credential_exists`, `credential_invalid`, `forbidden`. Ids com prefixo na borda (`workspace_…`, `connection_…`, `credential_…`; ADR-0013), convertidos só em `src/ids.rs`.
- **Um token por serviço chamador** (`CREDENTIALS_CALLER_TOKENS=api=<token>,connectors=<token>`), de no mínimo 32 caracteres, comparado em tempo constante, e só dos serviços que a política conhece. A política (`src/policy.rs`, `can(serviço, operação)`, nega por padrão): a API guarda, lê metadados, substitui e retira; só os Connectors leem o access token. O refresh token não sai do cofre: a renovação é dele (#247). A operação não permitida responde 403 `forbidden` antes de ler o corpo; não revela nada da credencial, porque a recusa vem do serviço, não do recurso.
- **Telemetria** por OTLP/HTTP como `agora-credentials` (ADR-0033), com a mesma configuração do Core: span por requisição (método, padrão da rota, status, chamador), o contador `credentials.operations` e o histograma `credentials.operation.duration`, por operação e resultado. Nenhum span, log ou métrica leva token, chave ou nome da conta: o token só atravessa o código dentro de `Secret`, cujo `Debug` não o imprime; o corpo inválido volta ao chamador e não vai para o log; a falha de decifrar sai com o id da credencial; os erros de banco, só com o código.

## Alternativas rejeitadas

- **Copiar a cifra da Dust como está, sem dado associado:** quem pode gravar no banco move o token de um workspace para outro e o cofre o entrega ao Connector do outro. A #99 já pedia o dado associado; ele não depende do KMS e entra agora.
- **AES-256-GCM:** o mesmo nível de proteção, mas a Dust usa ChaCha20-Poly1305 e a #99 aceita os dois; ficar com o da Dust facilita comparar com o código de origem.
- **Uma rota que acha a credencial pela Connection, para o chamador recuperar o id depois de um timeout:** pediria uma operação nova na política, e o chamador teria de saber quando chamá-la e conferir se a credencial achada é a que ele mandou. Repetir o próprio pedido já é o que o chamador faz depois de um timeout; o cofre compara o pedido com a credencial em uso, com os tokens abertos, porque o nonce aleatório faz o mesmo token cifrar diferente.
- **Devolver o id da credencial existente em qualquer `credential_exists`:** o chamador com tokens diferentes acreditaria que o cofre guarda os dele.
- **Uma chave derivada por workspace a partir da chave do ambiente:** é a forma da #99 (uma chave de dados por workspace), mas sem KMS a chave mestra continua no ambiente, e o dado associado já impede usar o token de um workspace no outro.
- **Chave em base64, como a Dust:** pediria uma dependência só para isso; 64 caracteres hexadecimais são o que `openssl rand -hex 32` escreve, e o serviço os lê sem biblioteca.
- **Tipos gerados para o TypeScript já nesta issue (o JSON Schema do ADR-0042):** ninguém do lado TypeScript chama o cofre ainda; o tipo exportado sem uso falha o `check:unused`. Nasce com o primeiro chamador, na #247.
- **Um crate comum de telemetria para o Core e o cofre:** mexer no Core enquanto outras issues do épico o mudam; com dois serviços, a cópia de `telemetry.rs` é menor que o crate. Vira crate quando entrar o terceiro serviço em Rust.

## Consequências

- Mais fácil: a #247 guarda, renova e marca `invalid` sobre o que existe; a #99 troca a origem da chave sem migrar a tabela.
- Mais difícil: trocar `CREDENTIALS_ENCRYPTION_KEY` deixa ilegíveis os tokens já guardados, até a #99 trazer versões e recifragem; cada ambiente tem a sua chave, e perdê-la obriga os Owners a reconectar.
- Proibido: token, refresh token, chave ou client secret em log, span ou métrica; leitura de token pela API; apagar linha de `credential`.
- Pendente: subir o cofre no staging (#256); fluxo OAuth, client secret e renovação (#247); KMS, envelope e rotação (#99).

## Como é conferido

- `cargo test -p agora-credentials`: `isolation.rs` (credencial de A copiada para B, e de uma Connection para outra, não decifra), `credentials.rs` (a linha não tem token em texto puro, ciclo guardar, ler, substituir e retirar, uma credencial em uso por Connection, o mesmo pedido repetido em sequência e ao mesmo tempo devolve a mesma credencial e um pedido diferente em qualquer campo recebe `credential_exists`, a reconexão grava o refresh token novo, outro workspace recebe 404, credencial `invalid` não é lida até a reconexão, corpo inválido recusado), `permissions.rs` (o token da API não lê o access token, o dos Connectors só o lê, rota sem token recusada), `startup.rs` (sem a chave ou com ela malformada, o binário sai com o nome da variável e sem o valor), `telemetry.rs` (palavra-canário fora de logs, spans e métricas; contador por operação e resultado) e os testes de unidade da cifra, da configuração e da política.
- `bun run check:dust`: o aviso da Dust em `cipher.rs` e `store.rs`.
- `./scripts/smoke-images.sh`: a imagem recusa subir sem a chave, sobe duas vezes no mesmo banco, guarda com o token da API, recusa a esse token a leitura do access token, entrega-o aos Connectors, não guarda o token em texto puro e exporta o span.

## Quando rever

Quando a #99 entrar (KMS, envelope e rotação), ou quando um terceiro serviço chamar o cofre e pedir uma permissão nova.

## Em linguagem simples

As senhas de acesso que o Notion e o Google dão ao Ágora ficam num cofre próprio, um serviço separado com banco separado. Antes de gravar, o cofre embaralha cada senha com uma chave que só ele conhece, e o embaralhamento leva junto a informação de a qual cliente e a qual conexão a senha pertence: se alguém copiar a senha de um cliente para a linha de outro, ela não abre. Só o serviço que sincroniza os documentos pode pedir a senha de volta; a API só guarda, troca e apaga. O risco que fica até a #99 é a chave morar numa variável do servidor: quem tiver o banco e as variáveis ao mesmo tempo consegue abrir as senhas.
