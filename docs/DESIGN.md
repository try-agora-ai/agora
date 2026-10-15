# Design no Figma

Como o arquivo de design do Ágora é organizado e como pessoas e agentes trabalham nele. Vale para quem lê, cria ou move qualquer coisa no Figma. O épico é o #83.

- **Arquivo:** [Ágora — Jornadas e wireframes](https://www.figma.com/design/LbWnGY1tdO9Iy66enamdfS), do time ÁGORA COMPANY.
- **Sentido:** o Figma é a fonte do design e o código segue o Figma. O código não escreve no Figma.
- **Acesso de agentes:** pelo MCP remoto da Figma. Carregue a skill `figma-use` antes de qualquer script no arquivo e `figma-design-to-code` antes de ler um componente para implementar.

## Páginas

A ordem e os nomes são estes. Página nova só entra mudando esta tabela.

| Página | O que mora lá | O que não mora |
| --- | --- | --- |
| `00 / Context` | Leitura do produto e o porquê do design | Tela, componente |
| `10 / Research` | Pesquisa de referência (capturas comentadas de outros produtos) | Design do Ágora |
| `20 / Foundations` | Cores, tipografia, espaçamento e raio do Ágora, e a direção de marca | Componente, tela |
| `30 / Components` | Só componentes e conjuntos de variantes publicáveis, um por nome | Frame de revisão, exemplo, tela, instância solta |
| `40 / Screens` | Telas aceitas, agrupadas em seções por área ou jornada | Exploração, alternativa descartada |
| `50 / Explorations` | Explorações, alternativas, revisões de componente e de tela, com data ou versão | Componente usado por tela aceita |
| `90 / Archive` | Legado e exemplos que saíram de uso, guardados para consulta | Nada que esteja em revisão |

## Nomes

Textos de interface e nomes de camadas ficam em inglês (ADR-0015). Termos do produto seguem o [glossário](GLOSSARY.md) (Room, agent, workspace, Collection).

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

As áreas dos componentes são as da interface: `Navigation`, `Room`, `Conversation`, `Agents`, `Library`, `Collections`, `Knowledge`, `Feedback`, `Controls`, `Metis` e `Work`. Área nova entra nesta lista no mesmo pull request.

### Variáveis

Os tokens do Figma viram as variáveis CSS da web com o mesmo nome, trocando `/` por `-` e tirando o grupo `color`: `color/primary-foreground` no Figma é `--primary-foreground` e `radius/lg` é `--radius-lg` no CSS. Só há o modo `Light`.

| Variable collection do Figma | Para quê | Forma | Exemplo |
| --- | --- | --- | --- |
| `Primitives` | Valores crus; nunca aplicados direto em componente ou tela | `color/<família>/<tom>`, `spacing/<px>`, `radius/<px>` | `color/stone/900`, `spacing/16`, `radius/12` |
| `Tokens` | O que componentes e telas usam, sempre apontando para um primitivo | `color/<token>` com os nomes do shadcn, mais os do Ágora | `color/background`, `color/sidebar-accent`, `color/agent-tint`, `color/message-own` |
| `Tokens` (medidas) | Espaçamento e raio que componentes e telas usam, apontando para um primitivo | `spacing/<passo>`, na escala do Tailwind (passo 1 = 4 px); `radius/<tamanho>` com os tamanhos do shadcn (`sm`, `md`, `lg`, `xl`, `full`) | `spacing/4` (16 px, a classe `p-4`), `radius/lg` |

- Um token do shadcn usa o nome do shadcn (`background`, `foreground`, `primary`, `primary-foreground`, `secondary`, `muted`, `accent`, `destructive`, `border`, `input`, `ring`, `sidebar`, `sidebar-foreground`, `sidebar-accent`, `sidebar-border` e os demais), para o código não precisar de tradução.
- Um token do Ágora tem nome de papel, não de cor: `agent-tint`, não `blue-light`. Entra nesta página no pull request que o cria.
- Toda variável tem escopo definido (cor de preenchimento, de texto, de borda, espaçamento, raio), para aparecer só onde faz sentido.

### Estilos de texto

| Forma | Exemplo |
| --- | --- |
| `Agora / <papel> / <tamanho> <peso>` | `Agora / Body / 14 Regular`, `Agora / Label / 13 Medium`, `Agora / Title / 28 SemiBold` |

- Papéis: `Display`, `Title`, `Heading`, `Body`, `Label`, `Caption` e `Wordmark`.
- A interface usa DM Sans; Instrument Serif só no `Wordmark`.
- Altura de linha e espaçamento entre letras ficam no estilo, nunca no nome.

A unificação das variáveis e dos estilos atuais para estes nomes é a #86.

## Feature com tela: o design vem antes do código

Decisão do fundador (2026-10-15). Toda feature que cria ou muda uma tela passa por três passos, nesta ordem:

1. **Design no Figma.** Um agente (ou uma pessoa) desenha a tela em `50 / Explorations`, numa seção com o número da issue, usando só componentes de `30 / Components` e variáveis de `Tokens`. Componente que falta é desenhado na mesma seção e marcado como novo.
2. **Revisão humana.** O fundador comenta no próprio Figma. O agente responde cada comentário com o que mudou e marca como resolvido só o que foi feito. O passo termina quando o fundador escreve o ok na issue de design.
3. **Código.** Só depois do ok a tela aprovada sobe para `40 / Screens`, o componente novo sobe para `30 / Components`, e a issue de código é liberada. Diferença entre o código e a tela aprovada é defeito, não escolha do agente.

Na quebra em issues, a tela vira uma issue de design (`mode: hitl`, rótulo `needs: design`) que bloqueia a issue de código.

## Regras

- **Componente nasce em `30 / Components` quando vai para o código.** Até lá, ele vive na exploração que o propôs.
- **Uma variante é parte do conjunto.** Variante solta, fora do conjunto do componente, não fica em `30 / Components`: entra no conjunto ou vai para `90 / Archive` com o nome `Archive / Loose variant / <nome>`.
- **Revisão de componente ou de tela é uma seção em `50 / Explorations`**, com versão ou data no nome. Quando aprovada, o componente sobe para `30 / Components` e a tela para `40 / Screens`; a seção de revisão fica onde está.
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
