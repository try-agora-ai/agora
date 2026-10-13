# ADR-0018: Skills de fornecedores são copiadas e travadas por commit, e a nossa regra vence a delas

Status: proposta
Data: 2026-10-13
Origem: decisão do fundador, sem issue, a partir da pesquisa sobre skills dos frameworks (2026-10-12), antes das issues do épico 1 que escrevem workflows, telas e arquitetura. Pull request #45.

## Contexto

Temporal, shadcn/ui e LikeC4 publicam skills oficiais, e quase toda biblioteca que usamos publica documentação para IA (`llms.txt`). Uma skill entra no contexto do agente como instrução. Lidas em 2026-10-12, as oficiais trazem três riscos: mudam na origem sem aviso; mandam executar código de versão móvel (a do shadcn roda `npx shadcn@latest` ao ser carregada); e ensinam versões e estilos que não são os nossos. Sessão do Claude Code na nuvem não instala plugin declarado no repositório: só chega o que está versionado. A execução automática de comandos por skills continua ligada (decisão do fundador).

## Decisão

- **Três skills de fornecedores, copiadas para `.agents/skills/<nome>/`**, com o nome da origem: `temporal-developer` (só `core` e `typescript`), `shadcn` e `likec4-dsl` (sem `evals/`). Cada uma no commit que foi lido, com a licença.
- **Trava em `.agents/skills/vendor.lock.json`:** origem, `ref`, commit completo, `paths`, licença, hash do conteúdo, ajustes locais (`patches`), comandos que a skill pode executar ao ser carregada (`allowedInjections`), quem revisou, quando, e as divergências conhecidas (`notes`). A lista `own` nomeia as skills que são nossas.
- **Não se edita skill de fornecedor.** O único ajuste local é o que está em `patches`. Hoje há um: a do shadcn troca `npx shadcn@latest` por `pnpm --filter @agora/web exec shadcn`, o CLI do `pnpm-lock.yaml`.
- **Atualização só por `pnpm skills:vendor <nome> --commit <sha>`,** em pull request próprio. O comando apaga `reviewedAt` e `reviewedBy` quando o conteúdo muda; quem relê o diff, como dado não confiável, assina de novo.
- **Precedência:** ADR aceita, `AGENTS.md`, skill nossa, skill do fornecedor travada, documentação do fornecedor. Na divergência, vale a nossa, e o pull request diz isso.
- **Índice de documentação em `docs/LIBRARIES.md`:** o endereço oficial de cada biblioteca. O `AGENTS.md` traz a regra de ler a página antes de usar uma API incerta e os avisos de versão (Hono 4, Drizzle 0.45 com aplicador próprio), e aponta para o índice, que não cabe no limite de tamanho do `AGENTS.md` (`pnpm check:agents`). O agente lê a página; não confia na memória.
- **Um servidor MCP no `.mcp.json`:** o do shadcn, pelo CLI travado (`pnpm --filter @agora/web exec shadcn mcp`). Nenhum outro.

## Alternativas rejeitadas

- **Plugin ou marketplace:** a sessão na nuvem não instala, e a versão variaria de máquina para máquina.
- **`npx skills add` e o `skills-lock.json` dele:** não guarda commit, licença, revisão nem ajuste local, e copia a skill inteira (862 KB na do Temporal).
- **Skills do Hono, do WorkOS e do Qdrant, agora:** a do Hono ensina a versão 5; a do WorkOS começa por um instalador que edita o projeto; a `qdrant-advisor` busca as instruções na internet a cada sessão. Ficam só no índice.
- **Agregadores de documentação (Context7 e similares) e skills comunitárias:** um terceiro entre o agente e a documentação, quando o fornecedor já publica `llms.txt`.
- **Desligar a execução de comandos por skills (`disableSkillShellExecution`):** o fundador decidiu manter ligada; a contenção é a lista de comandos permitidos na trava.
- **Subpasta `vendor/`:** o Claude Code só documenta a descoberta em `.claude/skills/<nome>/`.
- **Editar a skill do fornecedor para concordar conosco:** cada atualização viraria conflito, e a cópia deixaria de ser a do fornecedor.
- **Aviso de revisão vencida no `pnpm verify`:** um check que depende da data quebra o CI sozinho. A revisão com mais de 90 dias vai no relatório semanal.

## Consequências

- O agente recebe o conhecimento do fornecedor sem baixar nada em tempo de execução, igual em toda máquina e na nuvem.
- Três descrições a mais entram em toda sessão, e a do Temporal dispara com gatilhos largos.
- As skills continuam dizendo coisas que não seguimos (npm, `ts-node`, erro por exceção, editar componentes do shadcn, instalar de registries de terceiros, `npx likec4` sem versão). Cada uma está em `notes`; a contenção é a precedência, que depende de o agente obedecê-la.
- A skill do shadcn e o MCP só funcionam com `pnpm install` feito e Node 24. Numa sessão sem isso, a injeção de contexto falha.
- Fica proibido: editar uma pasta travada à mão; copiar skill de terceiros fora da trava; `@latest` em `allowed-tools`; comando executado ao carregar fora da lista; outro servidor no `.mcp.json` sem ADR.

## Como é conferido

- `pnpm check:skills` (`scripts/vendor-skills.mjs`, com teste), no `pnpm verify` e no job "Lint, types, tests and build" do CI, sem rede. Falha se: o hash de uma pasta travada diferir; houver em `.agents/skills/` pasta que não é nossa nem está travada; uma entrada da trava estiver incompleta (inclusive sem revisão assinada); qualquer skill tiver caractere Unicode invisível, byte NUL em arquivo que não é imagem, versão móvel em `allowed-tools` ou comando executado ao carregar fora de `allowedInjections`; uma pasta travada não estiver fora do Biome.
- Workflow "Vendor skills report", semanal (`pnpm skills:outdated`): abre ou atualiza uma issue com as skills cujos caminhos copiados mudaram na origem e com as revisões feitas há mais de 90 dias. Só relata.
- **O que o check não barra:** o conteúdo. Ele garante que a pasta é a que foi revisada, não que a revisão foi boa. Instrução ruim escrita em texto visível, comando sugerido no corpo da skill (fora da injeção e do `allowed-tools`), um `patch` que enfraquece a skill e uma mudança na própria trava passam. O seletor de emoji U+FE0F é aceito. Isso é do revisor (`docs/REVIEW.md`, item 7).
- Precedência, índice de `docs/LIBRARIES.md` e "só o MCP do shadcn": só revisão.

## Quando rever

- Migramos para o Hono 5, ou começa o épico 2 (Qdrant): reavaliar as skills que ficaram de fora.
- Uma skill travada induz o mesmo erro pela terceira vez: vira linha na nossa skill, ou a skill sai.
- O número de skills passa de seis, ou `/skill-doctor` mostra descrição cortada.
- O Claude Code passa a fixar plugin por commit também em sessão na nuvem.
- Os agentes deixam de abrir `docs/LIBRARIES.md` e voltam a errar a versão de uma API: os avisos de versão das bibliotecas afetadas sobem para o `AGENTS.md`.

## Em linguagem simples

Os fabricantes de três ferramentas que usamos (a que executa tarefas longas, a dos componentes de tela e a dos diagramas de arquitetura) publicam manuais escritos para agentes de IA. Em vez de deixar o agente baixar o manual da internet a cada vez, copiamos os três para dentro do repositório, numa versão que foi lida, e anotamos de onde veio cada um e uma impressão digital do conteúdo. Se alguém mexer na cópia, ou se entrar um manual que ninguém registrou, a verificação automática recusa a mudança. Onde o manual do fabricante diz uma coisa e as nossas decisões dizem outra, valem as nossas. O custo é reler os manuais quando o fabricante os atualiza; um robô avisa toda semana se isso aconteceu, sem trocar nada sozinho. O risco que fica é um manual trazer um conselho ruim que passe pela leitura: a máquina garante que o texto é o que foi lido, não que ele está certo.
