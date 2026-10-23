# ADR-0055: Toda mudança que chega à API com cookie só roda se o Origin for exatamente a origem do app

Status: proposta
Data: 2026-10-23
Origem: #322 (auditoria de engenharia dos épicos 1 e 2, achado I1). Complementa o ADR-0020 (sessão do Better Auth em cookie `SameSite=Lax`).

## Contexto

A sessão vai num cookie `SameSite=Lax`. Esse atributo só segura o cookie quando o pedido vem de outro *site*; uma página de outra *origem* do mesmo site (outro subdomínio, outra porta) recebe o cookie de volta num POST de formulário. A auditoria arquivou um agent assim. As rotas conferiam sessão e permissão, mas não de onde vinha o pedido; só o logout, que passa pelo Better Auth, já conferia a origem.

## Decisão

- Um middleware único, `requireAppOrigin` (`apps/api/src/http/middlewares/origin-check.ts`), na raiz do `createApp`, antes de todas as rotas: um pedido com método diferente de `GET`, `HEAD` e `OPTIONS` **e** com cabeçalho `cookie` só segue se `Origin` for igual, byte a byte, a `deps.webOrigin` (a origem de `BETTER_AUTH_URL`, a do app).
- `Origin` ausente é recusado (`missing`), `Origin: null` é recusado (`null`), qualquer outro valor é recusado (`untrusted`), inclusive a mesma máquina com outro esquema ou outra porta. É a política do Better Auth para pedidos com cookie, sem o recurso ao `Referer`: todo navegador que o app suporta manda `Origin` nesses métodos, também no mesmo domínio.
- `Host`, `X-Forwarded-Host` e o endereço em que a API foi alcançada nunca entram na conta: quem envia o pedido os escolhe, e atrás do nginx e do proxy do Vite a API vê o próprio endereço interno.
- Pedido sem cookie não é conferido: não há sessão a tomar emprestada, e a rota responde como a qualquer um (401 onde pede sessão).
- A recusa é o mesmo Problem que o logout já devolve: 403, `code: "bad_request"`, `title: "Request from an untrusted origin"`. Sem código novo em `contracts`.
- Observabilidade (ADR-0014): o contador `agora.http.origin.refusal` com o atributo `agora.origin.refusal_reason` (`missing`, `null`, `untrusted`) e uma linha `warn` "request refused for its origin" com método e motivo. Nunca o Origin enviado, o cookie, a rota com ids nem o corpo.
- Rota de escrita nova entra na lista `WRITE_ROUTES` de `origin-check.int.test.ts`; o teste compara a lista com `createApp(...).routes` e falha enquanto ela faltar.

## Alternativas rejeitadas

- **Conferir só na fronteira `requireSession`:** o login por email, o logout e a prévia de convite ficam fora dela, e cada sub-app novo precisaria lembrar; o middleware na raiz não depende de ninguém lembrar.
- **Aceitar `Origin` ausente como "não é navegador"** (o desenho do `CrossOriginProtection` do Go): abriria a porta aos navegadores antigos que não mandam `Origin` num POST de formulário, e divergiria do logout, que o Better Auth já recusa assim.
- **Token CSRF em cookie e cabeçalho (double submit):** exige mudar todas as chamadas da web e um endpoint para emitir o token; o `Origin` dá a mesma garantia nos navegadores suportados sem estado.
- **`SameSite=Strict`:** não resolve (o ataque é do mesmo site) e quebraria a volta do OAuth, que é uma navegação vinda do provedor.
- **Comparar `Origin` com `Host`:** o `Host` é escolhido por quem envia e, atrás do proxy, é o endereço interno da API.
- **Recorrer a `Sec-Fetch-Site` quando falta `Origin`:** os navegadores que mandam `Sec-Fetch-Site` também mandam `Origin`; seria um ramo morto.

## Consequências

- Mais fácil: uma rota nova de escrita nasce protegida, e a lista do teste obriga a dizer que ela existe.
- Mais difícil: um cliente fora do navegador que use o cookie da sessão (um script, o `curl` de quem depura) precisa mandar `Origin` com a origem do app. Os testes que montam o pedido "como a web" mandam (`signIn` de `@agora/domain/testing` já devolve o cabeçalho).
- Em desenvolvimento, abrir a web por outro endereço que o de `BETTER_AUTH_URL` (`127.0.0.1` no lugar de `localhost`) recusa as mudanças, como o logout já recusava.
- Proibido: rota de escrita fora da cadeia do `createApp`; ler `Host` ou cabeçalhos de proxy para decidir a origem; registrar no log o `Origin` recebido.

## Como é conferido

- `apps/api/src/http/origin-check.int.test.ts`: o formulário de outra origem do mesmo site não arquiva o agent; a origem do app arquiva; `null`, ausente, outro site, outro esquema e outra porta recusados; `Host` adulterado não passa e o `Host` interno não atrapalha; sem cookie responde 401; leitura sem `Origin` responde; cada uma das 41 rotas de escrita recusada de outra origem e aceita da do app; login com Google e Microsoft e conexão e reconexão do Notion pelas rotas; a linha de log com o motivo e sem cookie nem origem.
- `packages/telemetry/src/origin-metrics.unit.test.ts`: o contador por motivo, sem outro atributo.
- `e2e/cross-origin.spec.ts`: no Chromium, uma página em `localhost` noutra porta posta o formulário, o navegador manda o cookie da sessão e a API responde 403 sem arquivar o Atlas.

## Quando rever

Quando o app tiver mais de uma origem legítima (um app móvel, um domínio próprio por cliente), ou quando a API passar a aceitar credencial que não seja cookie (token de API), que não precisa desta conferência.

## Em linguagem simples

O navegador de quem está logado manda o "crachá" (o cookie) junto com qualquer pedido para o Ágora, inclusive pedidos que uma outra página, num endereço vizinho, faz escondida. Agora a API só aceita uma mudança (arquivar, apagar, enviar) se o próprio navegador disser que ela saiu de uma tela do Ágora. Não custa nada para quem usa o app; o risco que sobra é de navegadores muito antigos, que nem chegam a abrir o app.
