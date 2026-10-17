# Design no Figma

Como o arquivo de design do Ágora é organizado e como pessoas e agentes trabalham nele. Vale para quem lê, cria ou move qualquer coisa no Figma, e para quem desenha uma tela nova no pen.dev. O épico é o #83.

- **Arquivo:** [Ágora — Jornadas e wireframes](https://www.figma.com/design/LbWnGY1tdO9Iy66enamdfS), do time ÁGORA COMPANY.
- **Sentido (ADR-0028):** tela e componente novos são desenhados no pen.dev, e o `.pen` aprovado no repositório é a fonte; o código segue o `.pen`. O Figma é a documentação viva do que está em produção e foi validado no staging: só recebe a tela pela sincronização (veja "Feature com tela"), e nenhuma implementação o lê para decidir o que construir.
- **Acesso de agentes:** pelo MCP remoto da Figma (configuração em [LIBRARIES.md](LIBRARIES.md#figma-na-esteira-de-agentes)). As skills oficiais vêm do próprio MCP (`skill://figma/<nome>/SKILL.md`). Carregue `figma-use` antes de qualquer script no arquivo e `figma-design-to-code` antes de ler um componente para implementar.
- **Ligação com o código:** pelo nome do componente (veja "Nomes"); o Code Connect fica suspenso enquanto o time estiver no plano Pro da Figma ([ADR-0023](adr/0023-code-connect-suspenso-no-plano-pro.md)). O fluxo está na skill `componentes`.

## Cota do MCP

No plano Professional (o Pro), com assento Full, o MCP da Figma aceita "Up to 200 per day, 10 per minute" chamadas de ferramenta, e a cota é compartilhada por todos os agentes que usam o mesmo login. O limite de 15 por minuto é do plano Organization. Algumas ferramentas são isentas, "including tools that write to Figma files, such as" `add_code_connect_map`, `create_new_file`, `generate_figma_design` e `whoami`; a lista da Figma é de exemplos, não completa. As leituras (`get_design_context`, `get_metadata`, `get_screenshot` e afins) contam. Fonte: [Rate limits and access](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/), consultada em 2026-10-15; a Figma avisa que pode mudar os limites a qualquer momento.

- Junte o trabalho: um `use_figma` que lê ou muda vários nodes de uma vez, em vez de uma chamada por node; `get_metadata` uma vez para achar os ids, e depois só os nodes que a tarefa usa.
- Guarde o que leu (contexto, screenshot, ids) e trabalhe sobre essa cópia; leia de novo só para conferir uma mudança.
- Recebeu erro de cota: pare as chamadas ao MCP, escreva na issue o que falta ler e siga com o que não depende do Figma.

## Páginas

A ordem e os nomes são estes. Página nova só entra mudando esta tabela.

| Página | O que mora lá | O que não mora |
| --- | --- | --- |
| `00 / Context` | Leitura do produto e o porquê do design | Tela, componente |
| `10 / Research` | Pesquisa de referência (capturas comentadas de outros produtos) | Design do Ágora |
| `20 / Foundations` | Cores, tipografia, espaçamento e raio do Ágora, e a direção de marca | Componente, tela |
| `30 / Components` | Só componentes e conjuntos de variantes publicáveis, um por nome, sincronizados da biblioteca do pen.dev | Frame de revisão, exemplo, tela, instância solta |
| `40 / Screens` | Telas em produção e validadas no staging, sincronizadas do `.pen`, agrupadas em seções por área ou jornada | Tela que ainda não está em produção, exploração, alternativa descartada |
| `50 / Explorations` | Explorações e revisões de antes do ADR-0028, com data ou versão | Revisão nova (vai no pull request), componente usado por tela aceita |
| `90 / Archive` | Legado e exemplos que saíram de uso, guardados para consulta | Nada que esteja em revisão |

## Nomes

Textos de interface e nomes de camadas ficam em inglês (ADR-0015). Termos do produto seguem o [glossário](GLOSSARY.md) (Room, agent, workspace, Collection).

**Marca:** na interface em inglês, o nome é **Agora**, sem acento, inclusive no wordmark e nos textos acessíveis. **Ágora** fica nos textos em português (decisão do fundador, #85, 2026-10-15).

| O quê | Forma | Exemplo |
| --- | --- | --- |
| Componente | `Área / Componente` | `Conversation / Message bubble` |
| Ícone | `Icon / Lucide / <nome do Lucide>` | `Icon / Lucide / message-square` |
| Logo de terceiro | `Logo / Provider / <marca>` | `Logo / Provider / Notion` |
| Propriedade de variante | `Propriedade=Valor`, as duas com inicial maiúscula | `State=Searching`, `Area=Work` |
| Seção de telas | `Screens / <área ou jornada>` | `Screens / Room journey · 01–06` |
| Tela | `<Área> / <fluxo> / <estado>` | `Journey / 03 / Draft with mention` |
| Exploração ou revisão | `<assunto> · <versão ou data>` | `Library / v0.23 component review` |
| Item arquivado | `Archive / <motivo> / <nome antigo>` | `Archive / Example / Task / Review launch brief` |

As áreas dos componentes são as da interface: `Navigation`, `Room`, `Conversation`, `Agents`, `Library`, `Collections`, `Knowledge`, `Feedback`, `Controls`, `Metis`, `Overlay`, `People` (pessoas do workspace e convites, #123), `Work` e `Brand` (o wordmark e a cena da marca nas páginas de entrada, #170). Área nova entra nesta lista no mesmo pull request.

O nome do componente é também a ligação com o código (ADR-0023): `Conversation / Message bubble` é `MessageBubble`, em `apps/web/src/components/agora/message-bubble.tsx`. Renomear na biblioteca do pen.dev (`design/spike-pen/lib/<área>.mjs`) pede renomear no código no mesmo pull request, e a sincronização leva o nome novo ao Figma. O pull request do componente prova a ligação com o caminho do `.pen` e do PNG e o nome na biblioteca, não com o link do Figma (ADR-0028).

### Variáveis

Os tokens do Figma viram as variáveis CSS da web com o mesmo nome, trocando `/` por `-` e tirando o grupo `color`: `color/primary-foreground` no Figma é `--primary-foreground` e `radius/lg` é `--radius-lg` no CSS. Só há o modo `Light`.

**A fonte dos valores é a biblioteca do pen.dev (ADR-0028, #87).** As cores, o raio (`--radius`, de que saem os tamanhos pelos multiplicadores do `@theme`), o raio do compositor e as fontes são escritos em `design/spike-pen/build-lib.mjs`. Para mudar um token: mude o valor lá, gere a biblioteca (`node design/spike-pen/build-lib.mjs`) e copie o valor para o `:root` (ou o `@theme`, no caso das fontes e dos multiplicadores) de `apps/web/src/index.css`. O `bun run check:tokens`, no `verify`, compara as variáveis do `agora.lib.pen` com o `index.css` (inclusive a escala tipográfica, abaixo), token por token e nos dois sentidos, e diz o valor esperado; ele também recusa um segundo bloco de valores no CSS (o padrão do shadcn, um modo escuro). As variáveis `spacing/*` são a escala do Tailwind, que o CSS não redefine, e uma fonte nova entra com o pacote `@fontsource` dela importado no `index.css`, com a família exata que o `@font-face` do pacote declara (`"DM Sans Variable"`, no `@fontsource-variable`). Os raios do CSS são escritos em `px` ou `rem`; outra unidade é recusada.

| Variable collection do Figma | Para quê | Forma | Exemplo |
| --- | --- | --- | --- |
| `Primitives` | Valores crus; nunca aplicados direto em componente ou tela | `color/<família>/<tom>`, `spacing/<px>`, `radius/<px>` | `color/stone/900`, `spacing/16`, `radius/12` |
| `Tokens` | O que componentes e telas usam, sempre apontando para um primitivo | `color/<token>` com os nomes do shadcn, mais os do Ágora | `color/background`, `color/sidebar-accent`, `color/agent-tint`, `color/message-own` |
| `Tokens` (medidas) | Espaçamento e raio que componentes e telas usam, apontando para um primitivo | `spacing/<passo>`, na escala do Tailwind (passo 1 = 4 px); `radius/<tamanho>` com os tamanhos do shadcn (`sm`, `md`, `lg`, `xl`, `full`) | `spacing/4` (16 px, a classe `p-4`), `radius/lg` |

- Um token do shadcn usa o nome do shadcn (`background`, `foreground`, `primary`, `primary-foreground`, `secondary`, `muted`, `accent`, `destructive`, `border`, `input`, `ring`, `sidebar`, `sidebar-foreground`, `sidebar-accent`, `sidebar-border` e os demais), para o código não precisar de tradução.
- Um token do Ágora tem nome de papel, não de cor: `agent-tint`, não `blue-light`. Entra nesta página no pull request que o cria.
- Toda variável tem escopo definido (cor de preenchimento, de texto, de borda, espaçamento, raio), para aparecer só onde faz sentido.
- Uma cor com opacidade do Tailwind (`ring-ring/50`) vira, na biblioteca do pen.dev, uma variável derivada do token, `color/<token>-<opacidade>` (`color/ring-50`), porque o pen.dev só aceita opacidade no hex. Ela não tem variável CSS própria: o código continua com a classe do Tailwind.

### Escala tipográfica

Os tamanhos de texto e as alturas de linha que a web usa são tokens (#225): variáveis `text/<passo>` e `leading/<passo>` da biblioteca do pen.dev, escritas em `design/spike-pen/build-lib.mjs`, que viram `--text-<passo>` e `--leading-<passo>` no `@theme` de `apps/web/src/index.css` e as classes `text-<passo>` e `leading-<passo>` do Tailwind. O passo que o Tailwind já tem fica com o nome dele e não é redeclarado no CSS; o `check:tokens` o compara com o tema do Tailwind instalado.

| Variável | Valor | Classe | Onde |
| --- | --- | --- | --- |
| `text/11` | 11 px | `text-11` | Badge de agent, iniciais do workspace |
| `text/xs` | 12 px | `text-xs` (Tailwind) | Legendas, dicas, metadados |
| `text/13` | 13 px | `text-13` | Rótulos, itens de menu, linhas secundárias |
| `text/sm` | 14 px | `text-sm` (Tailwind) | Corpo, mensagens, campos |
| `text/base` | 16 px | `text-base` (Tailwind) | Legenda da cena da marca |
| `text/26` | 26 px | `text-26` | Título de página (All rooms) |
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
- A altura de linha da biblioteca é proporção, como o `lineHeight` do pen.dev. A que é medida fixa vem da escala de espaçamento: `leading-5` (20 px, o texto de 13 px), `leading-4`, `leading-9`, `leading-11` e `leading-4.25` (17 px, as iniciais do workspace).
- O tamanho do CSS não tem par `--line-height`: `text-13` muda só o tamanho, como o literal que substituiu, e a altura de linha vem de um `leading-*` ou do pai.
- Um passo novo entra na biblioteca, no `@theme` e no `cn` de `apps/web/src/lib/utils.ts`, que precisa conhecê-lo para não tomar `text-13` por cor (o teste `utils.test.ts` lê o `@theme` e acusa o que falta).
- Fora de `components/ui`, o `check:tokens` recusa, com o arquivo e a linha, todo valor arbitrário em `text-[…]`, `text-(…)`, `leading-[…]`, `leading-(…)` e na altura de linha depois da barra (`text-sm/[18px]`): `text-[13px]`, `text-[calc(13px)]`, `text-[clamp(13px,1vw,16px)]`, `text-[#fff]`. Passam só um `var()` de um token declarado no `index.css` (`text-[var(--text-13)]`, `text-(--text-13)`) e uma cor com a dica `color:` do Tailwind (`text-[color:var(--x)]`).

### Estilos de texto

| Forma | Exemplo |
| --- | --- |
| `Agora / <papel> / <tamanho> <peso>` | `Agora / Body / 14 Regular`, `Agora / Label / 13 Medium`, `Agora / Title / 28 SemiBold` |

- Papéis: `Display`, `Title`, `Heading`, `Body`, `Label`, `Caption` e `Wordmark`.
- A interface usa DM Sans; Instrument Serif no `Wordmark` e nos títulos das páginas de entrada (`Brand`, #170), pela variável `font/serif` da biblioteca e pela classe `font-serif` no código.
- Altura de linha e espaçamento entre letras ficam no estilo, nunca no nome.

A unificação das variáveis e dos estilos atuais para estes nomes é a #86.

## Feature com tela: o design vem antes do código

Decisões do fundador (2026-10-15; o lugar do design é o ADR-0028). Toda feature que cria ou muda uma tela passa por quatro passos, nesta ordem:

1. **Design no pen.dev.** Um agente desenha a tela em `design/<issue>-<assunto>/`, com um `build.mjs` que escreve cada `.pen` pelo editor sem interface (`pen interactive -o`, nunca o MCP do app), usando só instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`. Componente que falta entra no módulo da sua área, `design/spike-pen/lib/<área>.mjs` (`Navigation / Item` em `lib/navigation.mjs`), marcado como proposta e acrescentado à lista `rows` desse módulo; o `design/spike-pen/build-lib.mjs` junta as áreas e gera a biblioteca, e só muda para um token ou uma área nova (#228). O PNG de cada estado é exportado para um diretório temporário e levado para `png/` por `movePngs` (`design/move-pngs.mjs`), nunca por `renameSync`, que falha quando o temporário está em outro disco (#216). O gerador passa a lista dos PNGs que pediu (as telas desenhadas, os componentes filtrados), não a dos que o pen.dev escreveu: ele pode sair com 0 faltando PNG, e aí `movePngs` recusa sem tocar nos versionados; e `node design/spike-pen/check-pen.mjs` passa nos `.pen`. Os modelos são `design/123-members/` e `design/121-reconnect/`; o fluxo e as armadilhas estão em `docs/research/pen-dev.md`.
2. **Revisão humana no GitHub.** O fundador comenta no pull request da issue de design, no PNG, no `.pen` ou na conversa. O agente responde cada comentário atendido com o que mudou e o PNG novo. O passo termina com o ok do fundador no pull request.
3. **Código.** Depois do ok, a issue de código é liberada e segue o `.pen` e o PNG do repositório. Diferença entre o código e a tela aprovada é defeito, não escolha do agente.
4. **Sincronização com o Figma.** Quando o fundador valida a tela no staging, a issue de código ganha uma tarefa de sincronização: um agente sobe a tela para `40 / Screens` e o componente novo para `30 / Components` pelo MCP da Figma, com instâncias e variáveis do próprio arquivo, e registra o link na issue. O orçamento é de 3 a 6 chamadas por tela (`docs/research/pen-dev.md`, seção 5), num lote por dia, seguindo "Cota do MCP"; com erro de cota, o agente para e anota na issue o que falta.

A captura da tela no pull request vem do app rodando de verdade, com `NODE_ENV=development DEV_SIGN_IN=true bun run dev` e "Sign in as…" na página de entrada (README, "Entrar sem OAuth, só na sua máquina"); não monte uma prévia falsa com a API de teste.

### Ler e responder comentários

Vale para comentários no Figma, que agora é a documentação do que está em produção; a revisão de tela nova é no pull request. O MCP oficial não lê nem responde comentários. Use `node scripts/figma-comments.mjs`, que chama a [API REST de comentários](https://developers.figma.com/docs/rest-api/comments-endpoints/). O OAuth do MCP e o token REST são credenciais diferentes.

O fundador guarda seu personal access token, com os escopos `file_comments:read` e `file_comments:write`, em `~/.config/agora/figma-token`, fora do repositório, com permissão `600`. `FIGMA_TOKEN_FILE` troca **o caminho do arquivo**, nunca contém o token. O script lê esse arquivo diretamente: não copie a credencial para `.env`, argumento de comando, prompt, comentário ou log. Não precisa de escopo de leitura do conteúdo do arquivo.

1. Pelo MCP, leia os metadados da seção em revisão, incluindo seus descendentes. Salve em `/tmp/figma-section.json` um recorte com `fileKey`, `sectionId` e `nodeIds` (a seção e todos os descendentes). Um frame também pode ser a raiz do recorte. Confira que o recorte corresponde à issue e ao link em revisão; refaça depois de mover nodes.
2. Liste os threads abertos. A saída JSON inclui as respostas de cada raiz; comentários resolvidos e de outro recorte ficam fora.
3. Para cada pedido implementado, escreva em `/tmp/figma-reply.txt` o que mudou e o link do node atualizado. Responda pelo id da **raiz**, não pelo id de uma resposta. O comando relê os comentários e recusa raiz resolvida ou fora do recorte.
4. O fundador confere a resposta e marca como resolvido **na interface do Figma**. A API REST pública não oferece endpoint de resolução. Apagar um comentário não equivale a resolvê-lo.

Exemplo de recorte (substitua pelos ids lidos no MCP):

```json
{
  "fileKey": "LbWnGY1tdO9Iy66enamdfS",
  "sectionId": "123:456",
  "nodeIds": ["123:456", "123:457"]
}
```

```bash
node scripts/figma-comments.mjs list LbWnGY1tdO9Iy66enamdfS /tmp/figma-section.json
node scripts/figma-comments.mjs reply LbWnGY1tdO9Iy66enamdfS /tmp/figma-section.json <root-comment-id> /tmp/figma-reply.txt
```

Pins sem `node_id` ficam fora por padrão. Se a posição foi conferida na página pelo MCP, o recorte pode trazer `bounds: { "x": 100, "y": 200, "width": 400, "height": 300 }`, em coordenadas absolutas, para incluir esses pins. A API não identifica a página de um pin absoluto: confirme visualmente antes de responder quando houver regiões nas mesmas coordenadas em páginas diferentes. Prefira comentários ancorados em nodes.

O script só usa GET e POST no host oficial, recusa redirects e encerra cada request em 20 segundos. Em 403, confira validade e escopos; em 429, respeite o intervalo indicado pelo Figma antes de tentar de novo. Em falha de POST, confira o thread antes de repetir: a conexão pode ter caído depois da gravação. Não há retry automático. Apague os recortes e os textos de resposta temporários ao terminar; mantenha o token no local do fundador.

Na quebra em issues, a tela vira uma issue de design (`mode: hitl`, rótulo `needs: design`) que bloqueia a issue de código, e a issue de código leva o passo de sincronização com o Figma no fim.

## Diálogo, Sheet, popover ou página

Decisão do fundador (#109, 2026-10-15). O componente é [`Overlay / Dialog`](https://www.figma.com/design/LbWnGY1tdO9Iy66enamdfS?node-id=380-23027) (`380:23027`), com Kind=Form|Alert, Size=Small|Medium|Large e State=Default|Submitting|Submit error; o corpo troca pelo `Overlay / Dialog body slot` (`380:22889`). A anatomia (cabeçalho, corpo, rodapé) está no próprio componente.

| Quando | Use | Exemplos no Agora |
| --- | --- | --- |
| Tarefa curta que precisa de resposta antes de seguir e cabe numa vista. Bloqueia a página. | `Overlay / Dialog`, Kind=Form | New room, Add people and agents, renomear |
| Ação destrutiva ou difícil de desfazer | `Overlay / Dialog`, Kind=Alert | Arquivar agent, remover membro, sair da Room |
| Conteúdo que complementa a página e pede mais espaço ou leitura ao lado | `Sheet`, pela direita, 400 ou 560 de largura | Detalhes do agent, configurações da Room |
| Escolha pequena presa ao elemento que a abriu, sem bloquear a página | Popover; fecha ao escolher ou no clique fora | Seletor de menção, menu do workspace, filtros |
| Trabalho longo, em vários passos ou de alto risco, ou que precisa do conteúdo que o modal esconderia | Página inteira | Agent com muitas configurações |

Os painéis Members, Context e Metis fazem parte do layout: não são sobreposições.

**Tamanhos.** Small, 440: um ou dois campos, e todo Alert. Medium, 560: formulário curto ou lista com busca. Large, 720: lista com detalhes ou formulário em seções; maior que isso vira página. A altura vai até 85% da viewport, e só o corpo rola. Em tela estreita, a largura é a viewport menos 16 de cada lado. A ação principal nomeia o resultado ("Create room", "Add 3 members"), nunca "OK".

**Fechar.** O X, o Cancel e o Esc sempre fecham, exceto durante o envio (veja "Enviando"). O clique fora fecha um Form só se nada foi digitado; com texto, não faz nada. Um Alert nunca fecha no clique fora. Uma sobreposição por vez: um diálogo não abre outro; use um passo dentro dele ou um `Sheet`.

**Foco e teclado.** Ao abrir, o foco vai para o primeiro campo; num Alert, para o Cancel. Tab e Shift+Tab ficam dentro do diálogo e a página atrás fica inerte. Enter num campo roda a ação principal quando ela está habilitada. Ao fechar, o foco volta para o que abriu o diálogo; depois de criar algo, vai para a coisa nova (o compositor da Room nova).

**Erro e carregamento.**
- Erro de campo: embaixo do campo (`Controls / Form field`, State=Error), mostrado no envio e atualizado enquanto se digita. O texto fica, e o foco vai ao primeiro campo com erro.
- Enviando (State=Submitting): a ação principal mostra Loading; o X, o Cancel e o Esc esperam a resposta, para nada ser criado duas vezes.
- Erro da requisição (State=Submit error): o diálogo fica aberto com tudo o que foi digitado, a nota do rodapé diz o que falhou e a ação principal fica disponível para tentar de novo.
- Sucesso: o diálogo fecha e o resultado aparece na tela. Sem toast quando o resultado já está visível.

**Ação destrutiva (Kind=Alert).** O título é uma pergunta que nomeia o objeto ("Remove Atlas from this Room?"), a descrição dá a consequência, e a ação principal é Destructive, com o verbo ("Remove").

### Exemplo: criar uma Room

Jornada A, escolhida pelo fundador: a criação pede só o nome, e pessoas e agents entram depois, dentro da Room. Telas em [`Screens / Room creation`](https://www.figma.com/design/LbWnGY1tdO9Iy66enamdfS?node-id=391-25068) (`391:25068`).

1. O "+" ao lado de Rooms abre New room: um diálogo Form, Small, com um campo Name. O componente `Room / New room dialog` ainda não usa `Overlay / Dialog` como base; a reconstrução é a #118 (`Room / Create / New room · name typed`, `374:21345`). Sem descrição na criação. A ação é "Create room", e só o nome pode falhar.
2. A Room criada abre com o compositor ativo e com foco; quem criou é admin e vê "Add people" e "Add agent" (`Room / Empty / New room`, `375:17977`, da #108).
3. Adicionar abre o diálogo de membros: Form, Medium, com todos os agents do workspace e busca (`Room / Members / Add people and agents`, `374:21730`). É o mesmo diálogo que o admin usa depois, a qualquer momento.

A Room é vista só pelos membros. "Create your first Room", nos estados vazios de Work, abre o mesmo New room.

## Regras

- **Componente chega a `30 / Components` pela sincronização**, depois que a tela que o usa é validada no staging. Até lá, ele vive em `design/spike-pen/lib/`.
- **Uma variante é parte do conjunto.** Variante solta, fora do conjunto do componente, não fica em `30 / Components`: entra no conjunto ou vai para `90 / Archive` com o nome `Archive / Loose variant / <nome>`.
- **Revisão de componente ou de tela é o pull request da issue de design** (ADR-0028). As seções de `50 / Explorations` ficam onde estão, como registro.
- **Nada em uso é apagado.** O que sai de uso vai para `90 / Archive`. Antes de apagar qualquer componente, confira que ele não tem instâncias.
- **Antes de reorganizar, salve uma versão no histórico** (`Ctrl+Alt+S`, com o número da issue no nome). A API do Figma não salva versões: um agente pede isso a uma pessoa e espera.
- **Só componentes e variáveis do próprio arquivo.** Bibliotecas da comunidade (Material, iOS, macOS) não são ligadas ao arquivo.
- **Cor e medida vêm de variáveis de `Tokens`**, não de valores soltos nem de primitivos. Valor solto num componente é defeito.

## Como conferir uma reorganização

Pelo MCP, em leitura, antes e depois da mudança:

- quantos componentes e conjuntos há em `30 / Components`, e que não há outra coisa lá;
- quantas instâncias, em cada página, estão sem componente principal: o número precisa ser zero;
- a lista de páginas, na ordem da tabela acima.

O resultado vai na descrição do pull request da issue.
