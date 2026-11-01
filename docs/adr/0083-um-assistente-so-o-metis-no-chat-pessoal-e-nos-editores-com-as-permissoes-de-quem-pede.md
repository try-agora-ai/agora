# ADR-0083: Um assistente só, o Metis: no chat pessoal e como aba dos editores de agent e de Skill, com as permissões de quem pede, sugerindo sem gravar; a ajuda do produto é a Skill de origem Ágora "Agora help"

Status: aceita (2026-10-31)
Data: 2026-10-31
Origem: decisão do fundador de 2026-10-31, na conversa com o orquestrador, sobre a investigação `discovery-knowledge-and-assistant` (opção B-1) e as jornadas J4 e J5 de `builder-and-connections`. Aplica o épico #5 (Metis) e o #643 ("Criar e editar Skill com o Metis"); usa o ADR-0080 e o ADR-0082.

## Contexto

O produto precisa de um ajudante para criar agents e Skills, montar Collections, guiar Connections e Tools e explicar o próprio Ágora. O Metis já existe no glossário e no protótipo como agent pessoal, que usa o que a pessoa acessa e nunca publica sozinho. A outra forma seria um segundo assistente, de plataforma. A Dust tem um assistente visível que ganha capacidades por Skills e um ajudante escondido no builder; não tem um segundo assistente de plataforma. Hoje o modelo só é chamado no Run Worker, pela porta `AgentRuntime`.

## Decisão

- **Um assistente: o Metis.** Ele aparece no chat pessoal (épico #5) e como a aba "Metis" do editor de agent (para quem tem `canManageAgents`) e do editor de Skill (`canManageSkills`, só o Owner). Não entra em Room, não aparece no seletor de menção nem na lista de agents da Room, e não é um agent do catálogo. As entradas da Library ("New agent ▾ → With Metis", "Create skill ▾ → With Metis") e os vazios de Connections e Collections ("Ask Metis") levam a ele.
- **Sempre com as permissões de quem pede.** As listas que ele recebe (modelos, Tools, Skills, Collections, agents) são as que a pessoa pode escolher, lidas no servidor no workspace dela. O servidor descarta da resposta todo id fora dessas listas antes de devolvê-la. No editor, ele recebe o rascunho não salvo e as listas, com nomes e descrições, nunca o conteúdo das Collections.
- **Sugere, nunca grava.** Toda mudança volta como sugestão tipada (instruções, nome, descrição, modelo, Tools, Skills e, depois do ADR-0082, Collections do agent; na Skill, nome, descrição, "When to use", instruções e Tools), que a pessoa aplica no formulário com "Apply" ou descarta. Salvar continua sendo o "Review changes" de quem pode editar. Ele não salva, não publica, não posta numa Room, não instala Tool, não conecta conta, não cria Connection e não concede acesso: leva a pessoa à tela que faz isso.
- **Como a aba roda.** `POST /agents/assist` e `POST /library/skills/assist`, cada um com a policy do editor; quem não pode editar recebe 404. A API inicia um workflow curto no Run Worker, no padrão da #642, com uma tentativa e teto de tokens, e espera a resposta; a activity chama a `AgentRuntime` com as instruções fixas do Metis, as listas da pessoa e o rascunho. A primeira mensagem da aba é fixa e não chama o modelo.
- **Sem histórico na v1 da aba.** A conversa vive no editor e é descartada ao fechá-lo, com aviso. Nada é gravado no banco.
- **A ajuda do produto é uma Skill de origem Ágora, "Agora help".** Uma Skill de origem Ágora é escrita e mantida pelo Ágora, no código, igual em todo workspace, e só pode ser lida e equipada, nunca editada pelo Owner. A "Agora help" lê só a documentação de uso do Ágora e é equipada no Metis. Ela não vai a agents de workspace por ora.
- **Privacidade (ADR-0014).** O rascunho, a conversa e as sugestões não vão a log, span nem métrica; o log leva o id de quem pediu, o alvo (`agent` ou `skill`), a contagem de sugestões, as descartadas por id fora das listas e o resultado.

## Alternativas rejeitadas

- **Um agent de plataforma separado ("Ágora" ou outro nome):** dois ajudantes privados com a mesma perspectiva de permissão, e a pessoa teria que saber a quem perguntar; "Ágora" colide com o nome do produto; numa Room, agiria com as permissões da Room, a perspectiva errada para configurar.
- **O ajudante do editor como agent escondido e diferente do Metis (o Sidekick da Dust):** a mesma função com dois nomes.
- **Um agent "Help" de origem Ágora no catálogo, para as Rooms, desde já:** pede o conceito de agent de origem Ágora, ligado e desligado por workspace, antes de haver demanda; o fundador quer o Metis fora das Rooms por ora.
- **Gravar as sugestões numa tabela, com aceite no servidor:** só se justifica com histórico; na v1, o formulário já é o rascunho.
- **Mandar ao editor o conteúdo das Collections da pessoa:** o que ela lê em privado iria parar na configuração de um agent que outros usam.

## Consequências

- Mais fácil: um nome para aprender; as capacidades do Metis crescem por Skills de origem Ágora.
- Mais difícil: as instruções do Metis precisam separar o trabalho do dia a dia e a configuração; o épico #5 cresce e precisa dizer isso; a "Agora help" depende de haver documentação de uso publicada.
- Proibido: o Metis gravar configuração, conceder acesso, conectar conta ou postar numa Room; o servidor devolver dele id fora das listas de quem pede; mandar conteúdo de Collection para a aba do editor; pôr o Metis numa Room.

## Como é conferido

Ainda não está no código; entra pelas fatias de `slices-knowledge-metis` (M1 a M5). Os testes previstos:

- Rota da aba: 404 para quem não pode editar; dois workspaces; id de outro workspace, de Skill arquivada ou de Collection que a pessoa não lê, descartado; rascunho e conversa fora de log e span; uma tentativa e teto de tokens no workflow.
- Tela: "Apply" muda o formulário sem salvar; sem permissão, a aba não aparece.
- Skill de origem Ágora: não é editável nem arquivável pelo Owner; a "Agora help" lê só a documentação.

## Quando rever

Se o fundador quiser um ajudante que fale com o grupo dentro das Rooms, se as instruções do Metis para configurar e para o dia a dia se atrapalharem nas avaliações, ou se pedirem histórico da conversa no editor.

## Em linguagem simples

O Ágora tem um assistente só, o Metis. Ele conversa com você em privado e aparece dentro do editor quando você cria ou muda um agent ou uma Skill, sugerindo instruções, ferramentas e conhecimento. Ele só enxerga o que você enxerga, nunca salva nada sozinho e não fala nas Rooms. Para dúvidas sobre o produto, ele tem uma Skill de ajuda, mantida pelo Ágora, que lê a documentação de uso.
