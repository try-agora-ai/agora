# #121 · Faixa de reconexão

Design da [issue #121](https://github.com/try-agora-ai/agora/issues/121), no fluxo do pen.dev: arquivos `.pen` feitos pelo CLI sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request (ADR-0028). O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md). Substitui a exploração `#121 · Reconnecting` do Figma, com as decisões do fundador de 2026-10-15 (comentário da issue).

| Arquivo | Telas |
| --- | --- |
| `room.pen` | Room conectada (referência), Connecting, Reconnecting, Still reconnecting, Reconnected e Offline; Still reconnecting com o painel Members aberto (#138) a 1440 e a 1280; Still reconnecting e Offline numa tela de 320 px |
| `areas.pen` | A faixa fora da Room: Work sem Room aberta, Library e Manage → Members |
| `states.pen` | Os quatro estados do componente nos dois arranjos e em quatro larguras (960, 720, 607 e 288 px), com quando cada um aparece e sai |

Os PNG ficam em `png/<tela>.png` (escala 1), e os do componente novo em `png/components/` (um por estado e arranjo).

## Componente novo (proposta)

`Feedback / Connection banner`, em `build-lib.mjs`, com `State=Connecting|Reconnecting|Still reconnecting|Offline` e `Layout=Inline|Stacked`. Só acrescenta componentes à biblioteca; nenhum existente muda.

- **Layout=Inline**, com a faixa a partir de 720 px de largura: uma linha, com título, detalhe e "Try now" à direita. Nessa largura todo detalhe cabe numa linha, e a faixa tem 44 de altura nos quatro estados, para a página não pular quando o estado muda.
- **Layout=Stacked**, abaixo de 720 px: o título em cima, o detalhe embaixo e "Try now" sob o texto, alinhado com ele. É o que vale na Room a 1280 com o painel Members aberto (607 px) e numa tela de 320 px (288 px).
- Nos dois, o detalhe quebra em vez de encurtar: ele nunca passa por baixo de "Try now" nem da borda, e a faixa cresce para caber. Quem escolhe o arranjo é o código, pela largura da faixa (container query), não pela da janela.
- O texto é fixo por estado, sem propriedade de texto: quem escolhe o estado é o código.
- Connecting e Reconnecting levam os três pontos de `Conversation / Working dots`; Still reconnecting, `circle-alert`; Offline, `wifi-off`.
- "Try now" é `Controls / Button`, `Variant=Ghost`, só em Still reconnecting.
- Não há token de aviso (âmbar) no CSS: Still reconnecting se destaca com `color/secondary`, e os outros ficam em `color/muted`. Veja as perguntas.

## Estados

Os estados reais vêm de `apps/web/src/lib/realtime.ts`: o cliente avisa `connecting` ao abrir cada conexão, `open` quando chega o `ready` e `offline` no erro, e tenta de novo sozinho com espera de 1 s, 2 s, 4 s… até 30 s. Entre duas tentativas, o status alterna `offline` e `connecting`; a faixa não segue essa alternância, e sim o tempo desde que a conexão caiu, para não piscar.

| Estado | Aparece | Texto | Ação | Sai |
| --- | --- | --- | --- | --- |
| Connecting | 5 s depois de a página abrir, se a primeira conexão ainda não abriu | Connecting… Messages you send will go out once Agora is connected. | — | Quando a conexão abre |
| Reconnecting | 5 s depois da queda; na hora, no evento `online` do navegador; enquanto o "Try now" tenta | Reconnecting… Messages you send will go out when the connection is back. | — | Quando a conexão abre; vira Still reconnecting aos 20 s da queda |
| Still reconnecting | 20 s depois da queda, ou 20 s depois de a página abrir sem conexão | Still reconnecting… New messages may be delayed. Yours are saved and will be sent. | Try now: abre uma conexão na hora e zera a espera entre tentativas | Quando a conexão abre |
| Offline | Na hora, no evento `offline` do navegador, qualquer que seja o tempo | You're offline. Check your internet connection. Messages will be sent when you're back online. | — | No evento `online`, virando Reconnecting até a conexão abrir |
| (sem faixa) | A conexão abriu | — | — | — |

## Regras de posição e comportamento

1. A faixa fica logo abaixo do cabeçalho da área (`Work / Header` na Room e em Work, o título da página em Library e em Manage), no fluxo da página, e empurra o conteúdo para baixo. Não cobre o cabeçalho, o compositor, a barra lateral nem os painéis ao lado da conversa.
2. É da plataforma toda (decisão do fundador): o mesmo lugar e a mesma altura em Work, Library e Manage.
3. O compositor fica habilitado em todos os estados; as mensagens mostram "Sending…" até a conexão voltar (#13).
4. Ao reconectar, a faixa some sem toast de "Back online": as mensagens deixam de mostrar "Sending…" e as que chegaram durante a queda aparecem (tela Reconnected).
5. `navigator.onLine` não é confiável (MDN): Offline é só um aviso e não muda o que a pessoa pode fazer.
6. Acessibilidade: `role="status"` (anúncio educado) na faixa, que nunca recebe o foco; "Try now" entra na ordem do Tab.

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs           # a biblioteca, se mudou
$ node design/121-reconnect/build.mjs           # todas as telas, os PNG e os do componente
$ node design/121-reconnect/build.mjs room      # um arquivo só
$ node design/spike-pen/check-pen.mjs design/121-reconnect/*.pen
```

`build.mjs` escreve cada `.pen` do zero (só com o import `agora`) e manda os comandos `execute` ao editor sem interface; cada execução gera ids novos. A saída de cada sessão fica em `logs/<arquivo>.txt` e a do check em `logs/check.txt`.

## Limites conhecidos

- O app ainda não tem leiaute para tela estreita: a tela de 320 px mostra só a coluna da Room, sem a barra lateral, para provar que a faixa cabe.
- Library ainda não existe no código: a tela só mostra onde a faixa fica, sem desenhar o conteúdo da área.
- Hoje o cliente só abre a conexão de tempo real enquanto segue uma Room (`connect()` não abre nada sem Rooms seguidas). Fora da Room, a faixa depende de a #122 manter a conexão aberta em toda a plataforma, ou de mostrar só o Offline do navegador; está nas perguntas.
- Tipografia e larguras são literais, como na biblioteca (o check não as cobre).
