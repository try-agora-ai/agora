# ADR-0022: O Figma é a fonte do design e o Code Connect liga componentes ao código

Status: aceita; Code Connect suspenso no plano Pro (ADR-0023); o Figma deixa de ser a fonte e vira a documentação viva do que está em produção, e telas novas são desenhadas no pen.dev (ADR-0028)
Data: 2026-10-15
Origem: #85 — decisão do fundador registrada na issue em 2026-10-15

## Contexto

Pessoas e agentes precisam implementar o mesmo design sem manter duas fontes concorrentes. O fundador definiu o Figma como fonte e o fluxo de aprovação em `docs/DESIGN.md`. Claude Code e Codex precisam do mesmo acesso e das mesmas instruções.

## Decisão

- O sentido da implementação é Figma → código. O código não atualiza o design; divergências voltam à issue de design para revisão humana.
- O MCP remoto oficial (`https://mcp.figma.com/mcp`), autenticado por OAuth, é o acesso dos agentes ao design. As skills oficiais da Figma não são instaladas no repositório: o agente as carrega do próprio MCP (`skill://figma/<nome>/SKILL.md`), na versão do servidor. A skill `componentes` diz quando carregar cada uma.
- Code Connect liga o componente do Figma ao componente real e às suas props. O mapeamento acompanha a implementação; disponibilidade do plano e publicação da biblioteca são conferidas antes de ligá-lo.
- A implementação usa os tokens definidos em `docs/DESIGN.md` e compõe sobre o shadcn. O modo é só Light; modo escuro fica para uma decisão futura.
- Comentários usam um script local com a API REST e token fora do repositório; a resolução fica na interface do Figma, por falta de endpoint público.

## Alternativas rejeitadas

- **Código → Figma ou sincronização nos dois sentidos:** cria conflito sobre qual versão foi aprovada e está fora do escopo da #85.
- **Só capturas de tela:** perdem propriedades, variantes e tokens necessários à implementação.
- **Instalar as skills oficiais com `npx skills add`:** a `figma-use` traz seis U+200D em `references/plugin-api-standalone.d.ts`, que o `check:skills` barra, e as regras proíbem editar a cópia ou silenciar o check. O MCP já serve as mesmas skills, sempre na versão do servidor.
- **Token REST no MCP ou no repositório:** mistura acessos distintos e distribui uma credencial pessoal.
- **Tokens e componentes recriados por tela:** deixam o design divergir e impedem reuso consistente.

## Consequências

O design aprovado e o componente implementado passam a ter uma ligação explícita. O login é pessoal; Code Connect depende do plano e de componentes publicados. O review de tela precisa do Figma e a resolução de comentários continua humana. Esta decisão trata da esteira de desenvolvimento; não acrescenta serviço nem dependência entre sistemas em execução no modelo `architecture/`.

## Como é conferido

`bun run check:skills` confere a skill `componentes`; `node --test scripts/figma-comments.test.mjs` confere recorte, respostas e proteção do token. A leitura do mesmo componente pelo MCP no Claude Code e no Codex é prova manual registrada no pull request. Fidelidade visual, uso de tokens, Code Connect e modo Light são conferidos na revisão de cada implementação; não há check automático de equivalência Figma/código.

## Quando rever

Quando houver demanda aprovada de modo escuro, o MCP deixar de atender ao fluxo ou o plano impedir o Code Connect necessário ao produto.

## Em linguagem simples

O desenho aprovado no Figma guia o que aparece no aplicativo. Os agentes leem esse desenho com seu próprio login e reutilizam os componentes existentes. Um vínculo mostra qual componente do aplicativo corresponde ao desenho. Comentários são respondidos por um script, mas a pessoa resolve o comentário depois de conferir a mudança. O custo do Code Connect depende do plano da Figma.
