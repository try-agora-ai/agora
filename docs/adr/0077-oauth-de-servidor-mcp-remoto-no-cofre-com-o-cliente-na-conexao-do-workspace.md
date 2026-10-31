# ADR-0077: O cofre conecta um servidor MCP remoto por OAuth (descoberta, registro do cliente, PKCE S256 e `resource`), o cliente fica na conexão do workspace e as operações são listadas pelo Run Worker

Status: aceita (fundador, 2026-10-30); nota da #642 (2026-10-31): a listagem das operações pelo Run Worker é uma activity, num workflow curto (`toolOperationsWorkflow`) na task queue dos runs, que a API executa e espera pelo cliente do Temporal, com prazo de 60 s; a rota interna foi descartada porque o Run Worker não tem servidor HTTP, e o Temporal já liga a API a ele
Data: 2026-10-30
Origem: #619, fatia 0 do épico #618. Registra as decisões D3, D4, D5 e D6 do épico, tomadas pelo fundador em 2026-10-30. Emenda os ADRs 0043, 0044 e 0063.

## Contexto

O ADR-0063 liga uma Tool só por API key de uma conta compartilhada: a API lista as operações com o token que o Owner colou, antes de guardá-lo (E3), e o OAuth com registro dinâmico ficou para depois. O épico #618 quer o Connect por OAuth, como na Dust: o Owner autoriza no serviço e volta conectado, sem colar token. A spec MCP de autorização pede a descoberta do servidor de autorização (RFC 9728 e RFC 8414), o registro do cliente, PKCE S256 e o parâmetro `resource` (RFC 8707). O cofre (ADR-0043) só conhece clientes do ambiente, um por provedor fixo, guarda `mcp` sem refresh nem validade, e a API não lê token nenhum. Com OAuth, a API nunca tem o token em mãos, então o E3 do ADR-0063 não serve para listar as operações.

## Decisão

- **O fluxo OAuth de MCP fica no cofre.** Ele descobre os metadados do recurso protegido (RFC 9728) e do servidor de autorização (RFC 8414), registra o cliente, monta o endereço de autorização, troca o código e renova. A API continua dona do `state` (ADR-0044, emendado): de uso único, ligado à pessoa que começou e agora também à Tool; o callback só completa a conexão para quem começou o fluxo.
- **Registro do cliente:** pelo registro dinâmico (RFC 7591) quando o servidor de autorização o oferece, senão pelo cliente fixo que o catálogo de Tools traz (#623). Sem nenhum dos dois, a Tool não conecta por OAuth e o Owner usa a API key.
- **O cliente fica na conexão do workspace (D3).** O Owner sempre faz o primeiro OAuth da Tool, mesmo numa Tool pessoal (ADR-0078). O cofre guarda o cliente (id, segredo quando houver, endpoints descobertos, `resource` e scope) cifrado e ligado à credencial dessa conexão; a conta pessoal o reaproveita com um PKCE novo e nunca registra outro cliente. Desconectar a conexão do workspace desliga as contas pessoais da Tool.
- **PKCE S256 com o verifier no cofre.** O `code_verifier` nasce no cofre, fica cifrado com o pedido pendente e é usado uma vez na troca; nem a API nem o navegador o veem. A Dust o deixa em claro na metadata da conexão; aqui ele é segredo como o token.
- **`resource` (RFC 8707)** é o endereço do servidor MCP, enviado na autorização, na troca e na renovação.
- **`mcp` com renovação (emenda do ADR-0043).** O provedor `mcp` passa a guardar refresh token e validade quando vem do OAuth, e a renovação usa a trava e a regra de `superseded` que o cofre já tem, com o cliente e o `resource` da conexão. `invalid_grant` marca a credencial `invalid`, e a leitura devolve `credential_invalid`. Na credencial da conexão do workspace, a Tool fica "Needs reconnecting" pelo caminho do ADR-0064; na de uma conta pessoal, só a conta daquela pessoa fica para reconectar (ADR-0078). A Tool de API key continua como no ADR-0063, só com o token.
- **Desconectar** retira a credencial e apaga os tokens cifrados na mesma escrita: a linha fica, sem segredo, como registro (ADR-0024 e ADR-0043, que proíbem apagar a linha). Não revogamos no provedor (fora do épico #618).
- **Defesa contra SSRF no cofre.** Os endereços da descoberta, do registro, da autorização e do token vêm do servidor, não de nós: o cofre confere cada um com as regras do ADR-0063 (só `https`, endereço público, conexão só aos endereços conferidos, sem seguir redirecionamento), com uma lista de liberação só para desenvolvimento e testes, que a produção recusa.
- **A listagem das operações pelo Run Worker (D4, emenda do E3 do ADR-0063).** A API continua sem ler token (ADR-0043). A lista de uma Tool OAuth é lida por quem já pode ler `mcp`, o Run Worker, por uma activity ou por uma rota interna, que a #622 escolhe e registra num ADR novo ou numa nota na linha `Status` deste; ele lê com a conexão do workspace e devolve à API só as operações. A Tool de API key continua listada pela API com o token em mãos, antes de guardá-lo.
- **Código derivado da Dust (D5).** O que for copiado ou adaptado da Dust, no commit `d875b06de1f2a7363c913e5f72f34aac367aaa34` do clone local (MIT), leva o aviso de copyright e o commit nas primeiras linhas, entra na lista e tem o `LICENSE-DUST` no crate ou pacote: Rust em `rust/dust-derived.txt` e TypeScript em `dust-derived.txt`, os dois conferidos pelo `bun run check:dust`. As referências são o relatório da Dust e o mapa do Ágora, comentados no épico (D6).
- **Observabilidade.** Nenhum token, código, verifier, segredo de cliente, conta ou corpo de resposta do provedor em log, span, métrica ou erro; o endereço do servidor também não (ADR-0063).

## Alternativas rejeitadas

- **O cofre lista as operações (MCP no Rust):** um segundo cliente MCP, em Rust, ao lado da porta `ToolServer` do TypeScript, com a guarda e os prazos repetidos; o ADR-0012 põe no Rust só o núcleo de dados e o cofre, e o cofre guarda segredos, não fala MCP.
- **A API lendo o token de `mcp` para listar:** abre a regra do ADR-0043 justo no serviço exposto à internet, e um furo na API passaria a entregar tokens.
- **Descoberta e registro na API, com o `auth()` do SDK MCP:** o segredo do cliente e o verifier passariam pela API, que deixaria de ser um serviço sem segredo de terceiros.
- **Um cliente registrado por pessoa:** multiplica registros no servidor de autorização, que pode limitá-los, sem ganho; a Dust reaproveita o do workspace.
- **Client ID Metadata Document agora:** pede um endereço público nosso servindo o documento, e o staging está adiado; o registro dinâmico e o cliente fixo do catálogo cobrem os servidores do épico.
- **Apagar a linha da credencial ao desconectar:** perde o registro de que a conexão existiu; apagar os tokens já basta para que nada se leia depois.

## Consequências

- Mais fácil: o Owner conecta Linear, GitHub e outros sem colar token; a conta pessoal (ADR-0078) reaproveita cliente, troca e renovação.
- Mais difícil: o cofre ganha chamadas HTTP a endereços que o servidor indica, com a guarda contra SSRF em Rust; listar as operações de uma Tool OAuth depende do Run Worker de pé.
- Proibido: a API ler token de `mcp`; o verifier ou o segredo do cliente fora do cofre; uma conta pessoal registrar cliente próprio; código derivado da Dust sem o aviso.

## Como é conferido

- `bun run check:dust` e `scripts/check-dust.test.mjs`: o arquivo TypeScript listado sem o aviso, o pacote sem `LICENSE-DUST` e o arquivo com o aviso fora da lista falham, e uma cópia fora do Git do repositório não é lida (#619).
- O resto ainda não está no código: o fluxo no cofre, contra um servidor de autorização falso (registro dinâmico, PKCE errado e token sem `resource` recusados, renovação simultânea uma vez, `invalid_grant`, endereço privado recusado, canário), entra na #621 e na #628; o Connect do Owner e a listagem pelo Run Worker, na #622.

## Quando rever

Quando um servidor do catálogo só aceitar Client ID Metadata Document, ou quando a revogação no provedor entrar no produto.

## Em linguagem simples

Para ligar uma ferramenta como o Linear, o Owner clica em Connect, autoriza no próprio Linear e volta ao Ágora já conectado, sem copiar senha. Todo o vaivém dessa autorização, e as chaves que ele gera, ficam no cofre, que nunca as entrega à parte do Ágora exposta à internet. Para descobrir o que a ferramenta sabe fazer, quem pergunta é o serviço que roda os agents, que já pode usar essas chaves. O custo é o cofre passar a conversar com endereços que o serviço externo indica, por isso ele confere cada um antes de chamar.
