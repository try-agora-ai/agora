# Design do Ágora

Como implementar e revisar telas, com as regras de forma: nomes, tokens, escala tipográfica, diálogo, Sheet ou página. Na v1 interna, a tela nasce diretamente no app (ADR-0079). O épico é o #83.

- **Fluxo vigente (ADR-0079):** a tela vai direto ao app, com a Dust e as telas existentes do protótipo navegável [`try-agora-ai/agora-design-system`](https://github.com/try-agora-ai/agora-design-system) como referência. A aprovação prévia no protótipo do ADR-0065 está suspensa na v1 interna (veja "Feature com tela").
- **Forma, não regra:** o protótipo empresta a forma. Onde ele contradiz um épico, um ADR ou o [glossário](GLOSSARY.md), valem esses, e o protótipo é corrigido.
- **Ligação com o código:** pelo nome do componente (veja "Nomes"). O código da web não é copiado do protótipo: é escrito de novo sobre as primitives de `apps/web/src/components/ui`. O fluxo está na skill `componentes`.
- **Histórico:** os `.pen`, os PNGs e os scripts de `design/` são do fluxo anterior (ADR-0028). As telas do épico #4 já aprovadas ali (#379, #380 e #381) continuam a guiar o código delas, até a tela ser reorganizada pelo padrão novo; tela nova não é desenhada no pen.dev.
- **Figma, opcional:** o arquivo [Ágora — Jornadas e wireframes](https://www.figma.com/design/LbWnGY1tdO9Iy66enamdfS) fica como registro, e o Code Connect não é usado. Nenhuma issue, skill ou pull request o exige, e nada é implementado a partir dele (veja "Figma, opcional", no fim).

## Nomes

Textos de interface e nomes de camadas ficam em inglês (ADR-0015). Termos do produto seguem o [glossário](GLOSSARY.md) (Room, agent, workspace, Collection).

**Marca:** na interface em inglês, o nome é **Agora**, sem acento, inclusive no wordmark e nos textos acessíveis. **Ágora** fica nos textos em português (decisão do fundador, #85, 2026-10-15).

| O quê | Forma | Exemplo |
| --- | --- | --- |
| Componente | O nome React, em PascalCase, igual no protótipo e na web | `MessageBubble` |
| Arquivo do componente na web | `apps/web/src/components/agora/<componente>.tsx`, em kebab-case | `message-bubble.tsx` |
| Variante | Prop em camelCase, com o valor em inglês | `state="searching"`, `area="work"` |
| Ícone | O nome do Lucide | `message-square` |
| Estado endereçável no protótipo | `/screens/<tela>/<estado>`, em kebab-case | `/screens/room-settings/suspended` |

As áreas dos componentes são as da interface: `Navigation`, `Room`, `Conversation`, `Agents`, `Library`, `Collections`, `Knowledge`, `Feedback`, `Controls`, `Metis`, `Overlay`, `People` (pessoas do workspace e convites, #123), `Work` e `Brand` (o wordmark e a cena da marca nas páginas de entrada, #170). Área nova entra nesta lista no mesmo pull request.

O nome do componente é a ligação com o código (ADR-0065). O componente do protótipo e o da web têm o mesmo nome; renomear num lado pede renomear no outro, nos dois pull requests. Quando houver equivalente no protótipo, o pull request da web registra o nome do componente, a revisão e o estado usado como referência, com a captura real do app para comparação (veja "Feature com tela").

Nas telas de `design/`, do fluxo anterior, o componente se chama `Área / Componente` e a variante `Propriedade=Valor` (`Conversation / Message bubble`, `State=Searching`). Ao implementar uma delas, `Conversation / Message bubble` é `MessageBubble` e `State=Searching` é a prop `state`.

### Variáveis

Cor, raio e fonte são variáveis CSS com os nomes do shadcn e os papéis do Ágora, no `:root` de `apps/web/src/index.css` (as fontes e os multiplicadores do raio, no `@theme`). Há dois modos completos: `Light` em `:root` e `Dark` em `[data-theme="dark"]` (ADR-0095). Fontes, medidas e raios são compartilhados.

**A fonte dos valores é o protótipo, numa revisão fixada (ADR-0065).** O `src/index.css` do `agora-design-system` e o da web têm os mesmos valores, e o check de paridade que os compara é a #414. Até ela, o `bun run check:tokens`, no `verify`, compara o `index.css` com as variáveis de `design/spike-pen/agora.lib.pen` (inclusive a escala tipográfica, abaixo), token por token e nos dois sentidos, e diz o valor esperado. A restrição da serifa ao wordmark foi aprovada diretamente na #850 (ADR-0093); as duas paletas foram autorizadas na #855 (ADR-0095), diretamente no app durante a v1 interna. Cada cor da biblioteca tem valores para os dois modos, comparados nos dois sentidos pelo check. Por isso, para mudar um token hoje:

1. Mude o valor no protótipo, no pull request da tela que precisa dele.
2. No pull request da web, mude o mesmo valor em `design/spike-pen/build-lib.mjs`, gere a biblioteca (`node design/spike-pen/build-lib.mjs`) e copie o valor para o `index.css`.

O `check:tokens` admite exatamente os dois blocos de valores `:root` e `[data-theme="dark"]`, correspondentes aos modos `Light` e `Dark` da biblioteca (ADR-0095). Um token de cor novo recebe os dois valores em `design/spike-pen/build-lib.mjs`, na biblioteca gerada e no CSS. Outros blocos só apontam para tokens declarados, com `var(--x)` ou uma cor derivada deles; não têm uma terceira paleta. Sidebar, páginas, diálogos, menus, menções e dicas acompanham o tema ativo; a paleta exclusiva de popups da #716 saiu.

A pessoa escolhe **Light**, **Dark** ou **System** em **Appearance**, no menu da conta. O padrão é System; `agora:theme` salva a escolha apenas no navegador. O script de mesma origem `/theme.js`, no começo do `head`, aplica a escolha antes do CSS e de React; a CSP continua sem permitir script inline. O app acompanha mudanças do sistema e de outras abas. Armazenamento bloqueado não impede trocar o tema nesta visita.

Os neutros claros e escuros têm a mesma família mineral; a sidebar escura mantém `#202522`. Vermelho é reservado a erro e ação destrutiva. A revisão visual confere texto, bordas, estados e popups em 1440 e 390 px nos dois modos, sem as verificações de conformidade retiradas pelo ADR-0089. A cena da marca tem `brand-foreground` e `brand-scrim` próprios, estáveis sobre a pintura; `scrim` nomeia a sombra de fundo dos overlays.

O espaçamento é a escala do Tailwind, que o CSS não redefine. Uma fonte nova entra com o pacote `@fontsource` dela importado no `index.css`, com a família exata que o `@font-face` declara (`"Figtree Variable"`, no `@fontsource-variable`). Os raios do CSS são escritos em `px` ou `rem`; outra unidade é recusada.

- Um token do shadcn usa o nome do shadcn (`background`, `foreground`, `primary`, `primary-foreground`, `secondary`, `muted`, `accent`, `destructive`, `border`, `input`, `ring`, `sidebar`, `sidebar-foreground`, `sidebar-accent`, `sidebar-border` e os demais), para o código não precisar de tradução.
- Um token do Ágora tem nome de papel, não de cor: `agent-tint`, não `blue-light`. Entra nesta página no pull request que o cria.
- O raio usa os tamanhos do shadcn (`sm`, `md`, `lg`, `xl`, `full`), que saem de `--radius` pelos multiplicadores do `@theme`.
- Uma cor com opacidade do Tailwind (`ring-ring/50`) não tem variável CSS própria: o código continua com a classe do Tailwind. Na biblioteca de `design/`, ela é uma variável derivada do token, `color/<token>-<opacidade>` (`color/ring-50`), porque o pen.dev só aceita opacidade no hex.

A menção no texto de uma mensagem tem a cor de quem é mencionado (#728): `accent` com `accent-foreground` para uma pessoa, e `agent-mention` com `agent-mention-foreground` para um agent, um verde sálvia da paleta quente com o texto a 5,6:1.

A mensagem da própria pessoa usa o token `message-own` (`bg-message-own`), como a bolha do protótipo (#481); a dos outros, `muted`.

O cartão de um arquivo no composer (#1380) mostra o tipo por um ícone colorido: `file-document` (texto, Markdown, Word), `file-spreadsheet` (CSV, Excel), `file-presentation` (PowerPoint), `file-pdf` (laranja, porque vermelho é erro) e `file-code`, com o desenho em `file-icon-foreground`, branco nos dois modos e a pelo menos 3:1 sobre cada cor. Imagem sem miniatura e tipo desconhecido usam `muted` com `muted-foreground`.

Os papéis das marcas da barra, aprovados no PR #3 do protótipo, são `sidebar-muted-foreground` (No access), `sidebar-approval` (Approval needed), `sidebar-mention` (Mentioned) e `sidebar-working` (Agent working). O componente `RoomMarkIcon` usa um único ícone de 16 px; o ponto interno mede 8 px.

### Escala tipográfica

Os tamanhos de texto e as alturas de linha que a web usa são tokens (#225): `--text-<passo>` e `--leading-<passo>` no `@theme` de `apps/web/src/index.css`, que viram as classes `text-<passo>` e `leading-<passo>` do Tailwind. Até a #414, eles também são escritos como `text/<passo>` e `leading/<passo>` em `design/spike-pen/build-lib.mjs`, que o `check:tokens` compara (veja "Variáveis"). O passo que o Tailwind já tem fica com o nome dele e não é redeclarado no CSS; o `check:tokens` o compara com o tema do Tailwind instalado.

| Variável | Valor | Classe | Onde |
| --- | --- | --- | --- |
| `text/11` | 11 px | `text-11` | Badge de agent, iniciais do workspace |
| `text/xs` | 12 px | `text-xs` (Tailwind) | Legendas, dicas, metadados |
| `text/13` | 13 px | `text-13` | Rótulos, itens de menu, linhas secundárias |
| `text/sm` | 14 px | `text-sm` (Tailwind) | Corpo e campos (16 px no papel interface) |
| `text/base` | 16 px | `text-base` (Tailwind) | Mensagens e composer; títulos de diálogo e de Sheet (18 px no papel interface); legenda da cena da marca |
| `text/lg` | 18 px | `text-lg` (Tailwind) | Cabeçalho da Room e das páginas de detalhe da Library |
| `text/26` | 26 px | `text-26` | Título de página (All rooms); nome da Room (Room settings, Context); total de custo |
| `text/38` | 38 px | `text-38` | Wordmark |
| `text/40` | 40 px | `text-40` | Títulos das páginas de entrada |
| `text/44` | 44 px | `text-44` | Título da cena da marca |
| `text/5xl` | 48 px | `text-5xl` (Tailwind) | Wordmark da cena, da largura `md` para cima |
| `text/56` | 56 px | `text-56` | Wordmark da cena em tela estreita |
| `leading/normal` | 1,5 | `leading-normal` (Tailwind) | Texto de 12 e 14 px (as linhas de 18 e 21 px) e os avisos de 13 px |
| `leading/display` | 1,1 | `leading-display` | Títulos em Instrument Serif |
| `leading/wordmark` | 1,02 | `leading-wordmark` | Wordmark |
| `leading/tagline` | 1,45 | `leading-tagline` | Legenda da cena da marca |

- O tamanho que o Tailwind não tem leva o número de pixels no nome; a altura de linha leva o papel, porque em `leading-*` um número é passo do espaçamento (`leading-5` são 20 px).
- A altura de linha do token é proporção. A que é medida fixa vem da escala de espaçamento: `leading-5` (20 px, o texto de 13 px), `leading-4`, `leading-9`, `leading-11` e `leading-4.25` (17 px, as iniciais do workspace).
- O tamanho do CSS não tem par `--line-height`: `text-13` muda só o tamanho, como o literal que substituiu, e a altura de linha vem de um `leading-*` ou do pai.
- Um passo novo entra no protótipo, no `@theme` (e, até a #414, em `build-lib.mjs`) e no `cn` de `apps/web/src/lib/utils.ts`, que precisa conhecê-lo para não tomar `text-13` por cor (o teste `utils.test.ts` lê o `@theme` e acusa o que falta).
- Fora de `components/ui`, o `check:tokens` recusa, com o arquivo e a linha, todo valor arbitrário em `text-[…]`, `text-(…)`, `leading-[…]`, `leading-(…)` e na altura de linha depois da barra (`text-sm/[18px]`): `text-[13px]`, `text-[calc(13px)]`, `text-[clamp(13px,1vw,16px)]`, `text-[#fff]`. Passam só um `var()` de um token declarado no `index.css` (`text-[var(--text-13)]`, `text-(--text-13)`) e uma cor com a dica `color:` do Tailwind (`text-[color:var(--x)]`).

- Os títulos de diálogo e de Sheet (`FormDialog`, `ConfirmDialog`, `CatalogDialog`, o Sheet de um run) usam `text-base leading-6 font-semibold`, o passo do `DialogTitle` do protótipo (#481).
- Fora de `components/ui`, o `check:tokens` também recusa um tamanho de texto do Tailwind que esta tabela não lista (`text-xl`, `text-2xl`): a lista vem das variáveis `text/<passo>` da biblioteca.

### Papéis da escala

A escala é aplicada por papel, não componente a componente (#1310). Cada papel é uma região da tela; o componente continua usando os passos da tabela acima (`text-13`, `text-sm`, `size-4`, `h-8`) e o papel decide quanto eles medem.

| Papel | Onde | Medidas |
| --- | --- | --- |
| Leitura | Mensagens, composer, texto de página (Library, Manage, All rooms) | A escala acima, como está |
| Interface | Barra lateral, cabeçalho da Room, painéis da direita (Room details com Calls, Context, Room memory), menus, popovers, cartões de hover, diálogos e Sheets | Um degrau acima: `text-11` mede 12 px, `text-xs` 13, `text-13` 14, `text-sm` 16 e `text-base` 18. A classe que dá altura de linha (`text-xs`, `text-sm`, `text-base`) passa à do passo de destino; `text-xs`, que vira 13 px, fica sem ela, como `text-13`, e a altura vem do `leading-*` ou do pai; a unidade de espaçamento vai de 4 para 4,5 px, e ícones, alturas e alvos de clique acompanham |
| Dados densos | As tabelas de Manage (Runs, Usage, People) | A escala acima, para não perder linhas por tela |

- O papel interface é um bloco de `apps/web/src/index.css` que redefine `--text-*` e `--spacing` para os `data-slot` das primitives do shadcn (`sidebar`, `dropdown-menu-content`, `popover-content`, `hover-card-content`, `dialog-content`, `sheet-content`) e para `[data-scale="interface"]`, o atributo dos nossos componentes que não são primitives (o `WorkHeader` e os painéis da direita). Componente novo dessas regiões herda o papel sem classe nova; um painel novo ao lado da conversa leva `data-scale="interface"`.
- `--text-11` e `--text-13` ficam num `@theme` sem `inline`, para que `text-11` e `text-13` leiam a variável, como os passos do Tailwind.
- O `check:tokens` aceita esse bloco só se cada valor for um passo da biblioteca, se todo passo movido cuja classe dá altura de linha levar a do passo de destino (ou `initial`, quando ele não tem), e se a unidade de espaçamento estiver em px ou rem: o papel move a escala sem criar tamanho próprio.
- Dentro do papel, uma medida da escala é 12,5 % maior: o painel da direita, `w-96`, mede 432 px, e os diálogos Small e Medium (`sm:max-w-110`, `sm:max-w-140`), 495 e 630 px. A barra lateral, `w-64`, mede 288 px (63 recolhida), e os nomes das Rooms não truncam mais do que antes.

### Medidas, raios e sombras

Toda medida, raio e sombra vem da escala ou de um token (#481). A escala de espaçamento do Tailwind (um passo, 4 px) dá as medidas: `w-105` (420 px), `size-4.5` (18 px), `p-0.75` (3 px). Raio é um passo (`rounded-md`) ou um token de raio do `@theme` (`rounded-composer`, o `--composer-radius`). Sombra é um token `--shadow-*` do `@theme`: `shadow-pinned` (a linha de trabalho fixada) e `shadow-dialog` (todo diálogo).

Um valor arbitrário (`grid-cols-[…]`, `max-h-[…]`) só compõe a escala e os tokens: `--spacing(n)` para a medida (`grid-cols-[--spacing(35)_1fr]`, `max-h-[calc(100dvh-(--spacing(20)))]`), `var(--token)`, porcentagem, unidades da viewport, `fr`, `minmax` e `auto`. Fora de `components/ui`, o `check:tokens` recusa, com o arquivo e a linha:

- todo comprimento escrito em `px`, `rem` ou `em` dentro de um valor arbitrário (`w-[420px]`, `rounded-[10px]`, `max-h-[calc(100dvh-5rem)]`);
- toda sombra arbitrária (`shadow-[…]`, `shadow-(…)`), mesmo feita de tokens: a sombra nova vira token.

Não entram na regra as variantes, que não são medidas da tela: o colchete seguido de dois-pontos (`data-[state=open]:`, `@min-[720px]:`, a largura em que o aviso de conexão muda de linha). A única exceção com motivo é o canto do botão "Sign in with Google" (`rounded-[4px]`, `screens/SignIn.tsx`): é o do asset da marca, e o anel de foco segue o contorno que o Google desenhou.

### Fontes

A interface usa Figtree. Instrument Serif fica só no wordmark, inclusive na marca pequena da sidebar e no login (ADR-0093, ADR-0096, #850, #853). Títulos das páginas de entrada, cena da marca, convite e nomes das Rooms usam Figtree. `font/serif` e a dependência permanecem só para a marca. Peso, altura de linha e espaçamento entre letras vêm das classes do Tailwind e da escala acima, nunca de valor solto.

## Feature com tela

O [ADR-0079](adr/0079-tela-nova-vai-direto-ao-app-com-a-dust-e-o-prototipo-como-referencia.md) define o fluxo da v1 interna: a issue que cria ou muda tela vai direto ao implementador do app. A issue de design e o merge no protótipo não são pré-requisitos. Reativar a aprovação prévia exige um ADR novo.

1. **Referência e estados.** Identifique o padrão de UX da Dust capturado por jornada e as telas existentes do protótipo, quando houver. A pesquisa visual continua fazendo parte do trabalho. Leia os cenários, estados e regras da issue; decisões de produto pendentes voltam ao fundador.
2. **Implementação e prova.** Siga a skill `componentes`, os tokens, a escala tipográfica, os nomes do glossário, as regras de diálogo, Sheet e página e a acessibilidade. O pull request diz qual referência seguiu, fixa a revisão quando houver e mostra a captura real do app, estado por estado, com o cenário de quem vê a tela.
3. **Revisão e iteração.** Confira comportamento, coerência visual e regras do Ágora no pull request do app. O fundador avalia no staging; ajustes viram a próxima issue.

A captura vem do app rodando de verdade, com `NODE_ENV=development DEV_SIGN_IN=true bun run dev` e "Sign in as…" na página de entrada ([Entrar sem OAuth, só na sua máquina](DEVELOPMENT.md#entrar-sem-oauth-só-na-sua-máquina)); não monte uma prévia falsa com a API de teste. Quando houver captura de referência, apresente-a junto da captura do app.

**Histórico preservado.** O [ADR-0065](adr/0065-tela-nova-validada-navegando-no-agora-design-system.md) registra o fluxo de aprovação prévia suspenso pelo ADR-0079. As telas do épico #4 aprovadas no pen.dev (#379, #380 e #381) continuam como referência em `design/` até serem reorganizadas, sem retornar a um gate de protótipo.

## Diálogo, Sheet, popover ou página

Decisão do fundador (#109, 2026-10-15). O componente é o `Overlay / Dialog` de `design/`, com Kind=Form|Alert, Size=Small|Medium|Large e State=Default|Submitting|Submit error. Na web, ele é o `FormDialog` (Kind=Form) e o `ConfirmDialog` (Kind=Alert), sobre o `DialogSurface`, com a anatomia de cabeçalho, corpo e rodapé.

| Quando | Use | Exemplos no Agora |
| --- | --- | --- |
| Tarefa curta que precisa de resposta antes de seguir e cabe numa vista. Bloqueia a página. | `Overlay / Dialog`, Kind=Form | New room, Add people and agents, renomear |
| Ação destrutiva ou difícil de desfazer | `Overlay / Dialog`, Kind=Alert | Arquivar agent, remover membro, sair da Room |
| Conteúdo que complementa a página e pede mais espaço ou leitura ao lado | `Sheet`, pela direita, 400 ou 560 de largura | Detalhes do agent |
| Escolha pequena presa ao elemento que a abriu, sem bloquear a página | Popover; fecha ao escolher ou no clique fora | Seletor de menção, menu do workspace, filtros |
| Trabalho longo, em vários passos ou de alto risco, ou que precisa do conteúdo que o modal esconderia | Página inteira | Agent com muitas configurações |

Os painéis Room details e Sources (432 de largura, #846 e #1310) ficam ao lado da conversa a partir de 1280 px. Abaixo disso, ocupam a área de conteúdo; a conversa permanece montada, com o rascunho e a posição preservados, e volta ao fechar o painel. Sources abre pela resposta e leva de volta aos detalhes ou à própria resposta. Metis segue o layout da sua área.

**Tamanhos.** Medidos na escala de base; no papel interface, 12,5 % maiores (veja "Papéis da escala"). Small, 440: um ou dois campos, e todo Alert. Medium, 560: formulário curto ou lista com busca. Large, 720: lista com detalhes ou formulário em seções; maior que isso vira página. A altura vai até 85% da viewport, e só o corpo rola. Em tela estreita, a largura é a viewport menos 16 de cada lado. A ação principal nomeia o resultado ("Create room", "Add 3 members"), nunca "OK".

**Fechar.** O X, o Cancel e o Esc sempre fecham, exceto durante o envio (veja "Enviando"). O clique fora fecha um Form só se nada foi digitado; com texto, não faz nada. Um Alert nunca fecha no clique fora. Uma sobreposição por vez: um diálogo não abre outro; use um passo dentro dele ou um `Sheet`.

**Foco e teclado.** Ao abrir, o foco vai para o primeiro campo; num Alert, para o Cancel. Tab e Shift+Tab ficam dentro do diálogo e a página atrás fica inerte. Enter num campo roda a ação principal quando ela está habilitada. Ao fechar, o foco volta para o que abriu o diálogo; depois de criar algo, vai para a coisa nova (o compositor da Room nova).

**Erro e carregamento.**
- Erro de campo: embaixo do campo (`Controls / Form field`, State=Error), mostrado no envio e atualizado enquanto se digita. O texto fica, e o foco vai ao primeiro campo com erro.
- Enviando (State=Submitting): a ação principal mostra Loading; o X, o Cancel e o Esc esperam a resposta, para nada ser criado duas vezes.
- Erro da requisição (State=Submit error): o diálogo fica aberto com tudo o que foi digitado, a nota do rodapé diz o que falhou e a ação principal fica disponível para tentar de novo.
- Sucesso: o diálogo fecha e o resultado aparece na tela. Sem toast quando o resultado já está visível.

**Ação destrutiva (Kind=Alert).** O título é uma pergunta que nomeia o objeto ("Remove Atlas from this Room?"), a descrição dá a consequência, e a ação principal é Destructive, com o verbo ("Remove").

### Exemplo: criar uma Room

Jornada A, escolhida pelo fundador: a criação pede só o nome, e pessoas e agents entram depois, dentro da Room. As telas são de antes do ADR-0065 e ficam, como registro, em `Screens / Room creation` (`391:25068`) no Figma; os nomes abaixo são os delas.

1. O "+" ao lado de Rooms abre New room: um diálogo Form, Small, com um campo Name. O componente `Room / New room dialog` ainda não usa `Overlay / Dialog` como base; a reconstrução é a #118 (`Room / Create / New room · name typed`, `374:21345`). Sem descrição na criação. A ação é "Create room", e só o nome pode falhar.
2. A Room criada abre com o compositor ativo e com foco; quem criou é admin e vê "Add people" e "Add agent" (`Room / Empty / New room`, `375:17977`, da #108).
3. Adicionar abre o diálogo de membros: Form, Medium, com todos os agents do workspace e busca (`Room / Members / Add people and agents`, `374:21730`). É o mesmo diálogo que o admin usa depois, a qualquer momento.

A Room é vista só pelos membros. "Create your first Room", nos estados vazios de Work, abre o mesmo New room.

## Regras

- **Cor e medida vêm de tokens**, não de valores soltos. Valor solto num componente é defeito, no protótipo e na web.
- **Componente novo é composto sobre as primitives do shadcn**, que não são editadas: na web, `apps/web/src/components/ui` é código gerado; primitive nova entra pelo CLI do shadcn.
- **Nada é copiado do protótipo para a web.** O protótipo tem dados fixos e regras simuladas; a web escreve a forma de novo, com as regras do servidor.
- **Revisão de componente ou de tela acontece no pull request do app**, com referência visual e captura real; o fundador itera no staging (ADR-0079). O gate prévio de aprovação no protótipo do ADR-0065 permanece suspenso na v1 interna.

## Figma, opcional

O Figma e o Code Connect não são obrigatórios (ADR-0065). O arquivo [Ágora — Jornadas e wireframes](https://www.figma.com/design/LbWnGY1tdO9Iy66enamdfS) fica como registro das telas e das explorações de antes, e não é sincronizado com o produto. Quem quiser usá-lo como rascunho ou apresentação pode; nada é decidido nem implementado a partir dele. A configuração do MCP, se alguém precisar ler o arquivo, está em [LIBRARIES.md](LIBRARIES.md#figma-opcional).

O script de comentários continua no repositório, para responder um comentário deixado no arquivo. O MCP oficial não lê nem responde comentários: `node scripts/figma-comments.mjs` chama a [API REST de comentários](https://developers.figma.com/docs/rest-api/comments-endpoints/), com o personal access token do fundador (escopos `file_comments:read` e `file_comments:write`) em `~/.config/agora/figma-token`, fora do repositório, com permissão `600`. `FIGMA_TOKEN_FILE` troca **o caminho do arquivo**, nunca contém o token; não copie a credencial para `.env`, argumento, prompt, comentário ou log.

O recorte é um JSON com `fileKey`, `sectionId` e `nodeIds` (a seção e todos os descendentes, lidos pelo MCP); `bounds`, em coordenadas absolutas, inclui os pins sem `node_id`. Grave o recorte e o texto da resposta em arquivos de `mktemp` e apague-os ao terminar:

```bash
node scripts/figma-comments.mjs list LbWnGY1tdO9Iy66enamdfS <recorte.json>
node scripts/figma-comments.mjs reply LbWnGY1tdO9Iy66enamdfS <recorte.json> <root-comment-id> <resposta.txt>
```

Responda pelo id da **raiz**. O comando relê os comentários e recusa raiz resolvida ou fora do recorte, só usa GET e POST no host oficial, recusa redirects, encerra cada request em 20 segundos e nunca repete um POST que falhou: confira o thread antes de tentar de novo. A resolução é feita por uma pessoa, na interface do Figma, porque a API pública não tem esse endpoint.

### Cantos do produto

A #853 aumenta o raio-base (`--radius`, `radius/lg`) para 16 px e o do compositor (`--composer-radius`, `radius/composer`) para 24 px. Os demais passos continuam proporcionais ao raio-base. O botão padrão usa `rounded-lg`, ligado ao token, em vez de um raio fixo; a primitive é regenerada pela CLI do shadcn. As cores e a marca ficam iguais. O fundador escolheu Figtree após a comparação local entre quatro fontes; o token `font/sans` e a dependência oficial refletem a escolha (ADR-0096).
