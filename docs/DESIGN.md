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

Os nomes de variáveis e de estilos de texto são definidos na unificação das fundações (#86) e entram aqui quando ela terminar.

## Regras

- **Componente nasce em `30 / Components` quando vai para o código.** Até lá, ele vive na exploração que o propôs.
- **Uma variante é parte do conjunto.** Variante solta, fora do conjunto do componente, não é publicada. As que existem hoje têm o sufixo `(to merge into set)` e entram no conjunto na issue do componente.
- **Revisão de componente ou de tela é uma seção em `50 / Explorations`**, com versão ou data no nome. Quando aprovada, o componente sobe para `30 / Components` e a tela para `40 / Screens`; a seção de revisão fica onde está.
- **Nada em uso é apagado.** O que sai de uso vai para `90 / Archive`. Antes de apagar qualquer componente, confira que ele não tem instâncias.
- **Antes de reorganizar, salve uma versão no histórico** (`Ctrl+Alt+S`, com o número da issue no nome). A API do Figma não salva versões: um agente pede isso a uma pessoa e espera.
- **Só componentes e variáveis do próprio arquivo.** Bibliotecas da comunidade (Material, iOS, macOS) não são ligadas ao arquivo.
- **Cor e medida vêm de variáveis**, não de valores soltos. Valor solto num componente é defeito.

## Como conferir uma reorganização

Pelo MCP, em leitura, antes e depois da mudança:

- quantos componentes e conjuntos há em `30 / Components`, e que não há outra coisa lá;
- quantas instâncias, em cada página, estão sem componente principal: o número precisa ser zero;
- a lista de páginas, na ordem da tabela acima.

O resultado vai na descrição do pull request da issue.
