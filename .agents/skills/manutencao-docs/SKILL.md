---
name: manutencao-docs
description: 'Manter a organização dos docs e READMEs do Ágora. Use ao organizar documentação, consolidar instruções duplicadas ou vencidas, decidir onde documentar ou avaliar arquivo documental sem uso. Não cobre reorganização de código nem limpeza de arquivos não versionados.'
metadata:
  revisada-em: "2026-11-05"
---

# Manutenção de docs

Entregue entradas que levam à regra vigente e uma justificativa verificável para cada mudança. Comece pela necessidade do leitor: aprender, executar uma tarefa, consultar uma referência ou entender uma decisão. Use essa distinção para escolher o destino, sem impor novas pastas.

## Inventário antes da alteração

Leia a issue e seus limites, confira SHA e estado do Git e inventarie caminhos versionados. O [mapa da documentação](../../../docs/README.md) localiza as fontes; leia o `AGENTS.md` da pasta candidata antes de alterá-la. Registre pesquisa, plano e resultado conforme [issue-tracker](../../../docs/agents/issue-tracker.md), incluindo data, base examinada e limites.

Para cada candidato, identifique público, necessidade, autoridade, autoria e leitores reais. Busque referências também em código, configuração, geradores, testes e imagens de contêiner: Markdown pode ser entrada de runtime. Classifique como fonte canônica, guia operacional, referência local, pesquisa/handoff, histórico, gerado ou candidato à remoção. Compare alegações com a decisão vigente e com seu consumidor; código existente não prova execução bem-sucedida.

Antes de editar, registre na issue uma matriz curta:

| Caminho | Ação: manter, consolidar, mover ou retirar | Fonte canônica/destino | Consumidores e referências afetados | Evidência e risco |
| --- | --- | --- | --- | --- |

Cada ação precisa de motivo e destino da informação. Idade, tamanho ou ausência de link isolada não demonstram inutilidade. Preserve ADRs aceitos, licenças, provas e fontes necessárias a geradores; uma instrução operacional substituída segue a regra de aposentadoria do mapa. Para retirar um arquivo, demonstre que seus consumidores foram atendidos e sua informação necessária continua acessível. Sem essa prova, mantenha-o e registre a investigação pendente (#858).

## Escolha a fonte e corrija o lote

- **Entrada geral:** README da raiz apresenta o projeto e liga ao mapa; README local explica uso da pasta e liga à regra geral. Prefira links relativos descritivos a cópias de setup, comandos ou progresso que o código e as issues já fornecem.
- **Regra de agentes ou skill:** carregue `writing-for-agents`, incluindo `SKILL-MECHANICS.md` ao escrever skill. Consulte `skills-lock.json` para distinguir fornecedor de autoria própria; adaptações do Ágora ficam em `docs/agents/` ou na skill própria pertinente. Para criar/validar uma skill, use `skill-creator` disponível no ambiente.
- **Conflito de telas:** leia [DESIGN](../../../docs/DESIGN.md) e a decisão vigente indicada nele; confira também a descrição que dispara a skill, não só seu corpo. Preserve referências visuais, tokens, acessibilidade e decisões de produto.
- **Conflito de operação ou validação:** leia [DEVELOPMENT](../../../docs/DEVELOPMENT.md) e o script/configuração consumidor. Corrija a alegação vencida; mudar gate ou regra exige escopo próprio.
- **Termo ou decisão:** leia [regras de domínio](../../../docs/agents/domain.md) e o glossário/ADR pertinente. Divergência com decisão aceita fica como decisão pendente, sem resolvê-la por rearranjo editorial.
- **Fonte externa necessária:** carregue `research`; o destino de pesquisa definido pelo issue-tracker prevalece. Separe evidência confirmada de proposta editorial.

Aplique a menor correção autorizada, com links, índices e consumidores no mesmo lote. Mantenha evidência histórica identificável e instrução vigente fácil de encontrar. Mover código, alterar regra de produto ou executar limpeza geral pede outra tarefa; carregar esta skill apenas orienta o trabalho, não executa comandos.

## Prova de entrega

- [ ] Cada alteração tem fonte/destino, motivo e consumidores conferidos; histórico e material necessário permanecem acessíveis.
- [ ] Entradas e links levam à regra vigente, inclusive nos gatilhos de skills; índices e instruções locais continuam alcançáveis.
- [ ] Validação escolhida pelo consumidor real, conforme DEVELOPMENT; para skill, frontmatter validado e decisões exercitadas em cenário realista independente quando requerido pela tarefa. Correspondência de strings não prova essas decisões.
- [ ] Resultado na issue com SHA, comandos, exit codes e limites: distinguir leitura estática, navegação e execução, sem declarar prova que não ocorreu.
