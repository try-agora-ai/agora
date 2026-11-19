# ADR-0137: A foto de perfil do Google ou da Microsoft é copiada a cada login para o Postgres e servida pelo Ágora, só a quem está no mesmo workspace

Status: proposta
Data: 2026-11-19
Origem: #1203, pedido do fundador em 2026-11-19 ("as pessoas vão ter foto de perfil… puxe isso [do Google e da Microsoft]"). Ele delegou ao orquestrador, em 2026-11-18, as decisões pendentes, que pode rever no staging: a foto é copiada e servida pelo Ágora, vale só dentro do workspace e é atualizada a cada login. Até aqui, o adaptador do login (ADR-0020) desligava a foto da Microsoft, porque "o produto não mostra nenhuma".

## Contexto

O produto só mostrava iniciais. O login já tem o necessário para a foto:

- o Google manda o endereço dela no ID token (`picture`), com o escopo `profile`, que o login já pede;
- a Microsoft a entrega pelo Graph (`/me/photos/{tamanho}/$value`), com o escopo `User.Read`, que o login também já pede.

O Better Auth sabe buscar a foto da Microsoft, mas a guardaria inteira, em base64, na coluna `user.image`. Do Google ele guardaria só o endereço. E as duas só seriam gravadas na criação da conta: com `overrideUserInfoOnSignIn`, o login seguinte reescreveria também o nome e o email.

Carregar a foto direto do provedor no navegador tem três problemas:

- o navegador de cada colega chamaria o Google ou a Microsoft a cada tela, o que entrega a eles quem olha quem;
- o endereço do Google pode mudar ou expirar;
- a CSP da web aceita imagem só de `'self'` (e da origem dos anexos), e abrir o `img-src` para os domínios dos provedores afrouxaria essa regra para todas as telas.

## Decisão

- **Buscar ao fim do login.** Depois de um login com Google ou Microsoft que abriu sessão, o adaptador do Better Auth lê os tokens da conta pelo próprio Better Auth (`getAccessToken`, que os decifra) e busca a foto:
  - do Google, o endereço que o `picture` do ID token traz, só se for `https` num host `*.googleusercontent.com`;
  - da Microsoft, `GET https://graph.microsoft.com/v1.0/me/photos/96x96/$value`, com o token de acesso. 96 px cobrem o maior avatar da web (40 px) em densidade dupla.

  Nenhum escopo novo é pedido. A busca tem 3 s de limite e não segue redirecionamento, para só alcançar os hosts conferidos. O corpo é lido aos pedaços e cancelado ao passar do teto. Uma falha, da busca ou da gravação, nunca derruba o login: a pessoa fica com a foto que já tinha, ou com as iniciais.
- **Guardar no Postgres.** A cópia fica na tabela global `user_photo`, uma linha ativa por pessoa, como `user` (ADR-0020), com os bytes (`bytea`), o tipo e `updated_at`. A tabela entra na lista de tabelas globais de `schema-conventions.ts`. Cada login substitui a cópia. Se o provedor responde que não há foto (o Graph devolve 404), a linha é marcada `removed`, com `removed_at`, e nunca é apagada (ADR-0024). As leituras só consideram a linha `active`, e a unicidade por pessoa vale só entre as ativas: uma foto que volta é uma linha nova.
- **Só imagem que servimos.** O tipo é lido dos primeiros bytes, nunca do cabeçalho do provedor: só JPEG, PNG, WebP e GIF, até 512 KB. Um `check` no banco repete as duas regras. SVG é recusado, para que nenhum script chegue servido pela nossa origem.
- **Servir só no workspace.** `GET /people/:userId/photo` entrega os bytes com o tipo guardado e `X-Content-Type-Options: nosniff`. O cache é `Cache-Control: private, no-cache`, com a versão como `ETag`: o navegador guarda a foto, mas pergunta de novo antes de cada uso. Assim a política roda toda vez, quem perdeu o acesso deixa de ver a foto, e uma foto sem mudança custa só um 304. A decisão é de `canSeePersonPhoto`: quem pede e a pessoa da foto precisam estar ativos no mesmo workspace. Pessoa de outro workspace, removida, sem foto, ou id malformado recebe 404, sem distinção entre os casos. Sem sessão, a resposta é 401, como em toda rota autenticada: a fronteira do sub-app decide antes de saber de qual pessoa se trata, então o 401 não revela nada da foto.
- **A versão no contrato.** Os contratos que descrevem uma pessoa ganham `photoVersion` (aditivo, `null` sem foto e por padrão numa resposta antiga): `MeResponse.user`, `MemberResponse`, `RoomResponse.members`, `DirectMessageSummary.with` e `DirectMessagePeopleResponse.people`. A versão é o instante em que a cópia foi guardada. A web monta o endereço `/api/people/<id>/photo?v=<versão>`: uma foto nova é um endereço novo. Quem entra numa Room já aberta chega pelo log sem a versão, e a web relê a Room uma vez para buscá-la.
- **Um componente.** `Avatar` mostra a foto quando há versão e as iniciais sem ela ou quando a imagem falha. Ele está na mensagem direta (lista e cabeçalho), no autor da mensagem, no painel de pessoas da Room e nos rostos de quem está online, em Manage → People e no menu da própria pessoa.
- **Privacidade (ADR-0014).** Nem a foto nem o endereço do provedor vão a log, span ou métrica. O log de falha leva só o provedor e o motivo (`no_token`, `provider_error`, `redirected`, `unsupported_type`, `too_large`, `unreachable`, `store_failed`). O contador `agora.profile_photo.fetched` leva só o provedor e o resultado (`stored`, `none`, `failed`).

## Alternativas rejeitadas

- **Carregar a foto direto do provedor no navegador.** É o mais simples, mas expõe ao provedor quem olha quem, depende de um endereço que muda e pede abrir o `img-src` da CSP.
- **Deixar o Better Auth gravar em `user.image`.** A foto da Microsoft iria em base64 numa coluna de texto lida em toda sessão. A do Google seria só um endereço. E só a criação da conta gravaria, a não ser com `overrideUserInfoOnSignIn`, que reescreve também nome e email.
- **Armazenamento de objetos (S3) para os bytes.** O bucket hoje é dos Connectors (ADR-0004), e a API não fala com ele. Uma foto de 96 px tem poucos kilobytes, uma por pessoa: o Postgres basta e mantém a cópia na mesma transação e no mesmo backup da pessoa. O sinal para rever é foto enviada pela própria pessoa ou em tamanho grande.
- **Endereço sem versão, com a web sempre pedindo e caindo nas iniciais no 404.** Faria uma requisição perdida por pessoa sem foto em cada tela, e o cache mostraria a foto antiga depois de uma troca.

## Consequências

- **Mais fácil:**
  - foto de agent ou enviada pela pessoa (fora do escopo de #1203) pode usar a mesma rota e o mesmo componente;
  - a web nunca carrega imagem de fora da sua origem, e a CSP continua `img-src 'self'`.
- **Mais difícil:**
  - o login fica até 3 s mais lento quando o provedor demora;
  - a foto só muda quando a pessoa entra de novo;
  - quem entrou pelo link por email ou pelo login direto de desenvolvimento não tem foto;
  - no deploy da #1207 (migration 0091), a API anterior não grava fotos entre a migration e a troca da API: o login segue, e a foto vem no login seguinte. A janela foi aceita pelo orquestrador.
- **Proibido:**
  - servir a foto fora do workspace da pessoa;
  - mandar o endereço ou o conteúdo da foto para log ou telemetria;
  - servir um tipo que não foi lido dos bytes.
