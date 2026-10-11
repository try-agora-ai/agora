# Glossário do Ágora

> **Status: proposta, aguardando aprovação do fundador.** Montado em 2026-10-11 a partir das decisões de produto e das issues #1 a #32. Enquanto for proposta, a checagem de sinônimos só avisa.

Um nome por conceito, no código, na interface e nos textos. Quem escreve issue, código, teste ou documentação usa o termo desta tabela. Para mudar um termo, mude esta tabela no mesmo pull request, com a aprovação do fundador.

Como ler as colunas:

- **Nome no código** vem das issues publicadas (tabelas, campos e tipos de evento). O produto ainda não tem código: confira o nome aqui antes de criar o primeiro uso. "A definir" quer dizer que nenhuma issue fixou o nome.
- **Nome na interface** é o texto em inglês que a pessoa vê.
- **Sinônimos a não usar**: os que estão entre crases são procurados por `pnpm check:glossary`. Os demais são palavras comuns da língua (por exemplo, "execução"), que só não podem servir de nome para o conceito; ficam para a revisão.

## Termos

| Termo | Definição | Nome no código | Nome na interface | Sinônimos a não usar |
| --- | --- | --- | --- | --- |
| workspace | O espaço de uma organização no Ágora: reúne pessoas, Rooms, agents e conteúdo. Todo dado pertence a um workspace, e nenhuma consulta cruza workspaces. | `workspace`, `workspace_id` | Workspace | `tenant`, `espaço de trabalho`, organização (como nome da entidade) |
| Owner | Cargo do workspace acima de todos: convida, promove e remove pessoas, autoriza quem cria agents e lê todas as Rooms sem ser membro, com cada abertura registrada. O workspace nunca fica sem Owner. | `workspace_member.role = 'owner'` | Owner | `admin do workspace`, `workspace admin`, `administrador do workspace` |
| member | Pessoa que faz parte do workspace sem ser Owner. Cria Rooms e participa das Rooms a que for adicionada. Em texto corrido: "pessoa do workspace". | `workspace_member.role = 'member'` | Member | `integrante`, membro (sozinho, para o workspace: "membro" é da Room) |
| Room | Conversa compartilhada entre pessoas e agents de um workspace, com um log de eventos ordenado que todos leem na mesma ordem. | `room`, `room_id`; id `room_…` | Room | `sala`, canal, grupo |
| admin da Room | Membro da Room com o papel de admin: adiciona e remove pessoas e agents, promove e rebaixa membros e declara as Collections que a Room pede. Quem cria a Room vira admin, e a Room nunca fica sem admin. | `room_member.role = 'admin'` | Admin | `dono da Room`, `moderador`, `owner da Room` |
| membro da Room | Pessoa adicionada a uma Room por um admin. Só o membro ativo lê e escreve nela. | `room_member` (`role = 'member'`, `status = 'active'`) | Member | `participante` |
| agent | Colaborador de IA do workspace, criado no catálogo e adicionado a Rooms. Só age quando uma pessoa o menciona numa Room em que ele está. | `agent`, `agent_id`, `room_agent`; id `agent_…` | Agent | `bot`, `agente de IA`, `assistente virtual` |
| agent version | Versão da configuração de um agent (nome, descrição, instruções e modelo). Cada edição salva cria uma nova, e o run guarda a versão que usou. | `agent_version`, `agent_version_id`, `agent.current_version_id` | não aparece | `revisão do agent` |
| run | Um pedido a um agent, do começo ao fim: nasce de uma menção, roda de forma durável e termina com uma resposta postada, uma falha ou uma parada. Tem limites de passos, tempo e custo. | `run`, `run_id`, evento `run.state_changed`; id `run_…` | Run (tela "Runs", em Manage) | `invocação`, execução (como nome da entidade), tarefa, job |
| menção | Referência a um agent ou a uma pessoa dentro de uma mensagem, gravada pelo id. A menção de uma pessoa a um agent da Room cria um run; a menção escrita por um agent não aciona ninguém. | `mentions: [{ type, id }]` no payload de `message.posted` | `@name` | `marcação`, tag, citação |
| evento da Room | Registro gravado no log da Room: uma mensagem ou uma mudança de estado (membro adicionado, agent removido, run mudou de estado). Não é alterado nem apagado. | `room_event`, `event_id`, `type` (`message.posted`, `member.added`, …); escrito só por `appendEvent` | mensagem ou linha de sistema na conversa | `histórico de eventos`, timeline |
| seq | Número de sequência de um evento dentro da Room: inteiro crescente e sem buracos. É a ordem que todos veem e o ponto de retomada depois de uma queda de conexão. | `seq`; derivados: `trigger_seq`, `last_read_seq`, `reply_to_seq` | não aparece | `sequence number`, `número de ordem`, posição, offset |
| Collection | Conjunto de conteúdo escolhido nas fontes do workspace. É a unidade de permissão: pessoas recebem acesso a Collections, e cada Room pede um conjunto delas. | `collection`, `collection_id` | Collection | `coleção`, `data source view`, pasta |
| Connection | Ligação do workspace a um serviço externo (Notion, Google Drive, o serviço de uma Tool), com conta compartilhada ou pessoal. As credenciais ficam no cofre (Connection Credentials). | `connection` (a confirmar no épico 2) | Connection | `fonte conectada`, conexão (como nome da entidade; "conexão" continua valendo para rede) |
| Tool | Capacidade que um agent chama para buscar ou agir: as internas buscam na Library, as externas agem em outro sistema. Numa Room só vale Tool com Connection de conta compartilhada e público igual ao Workspace ou a uma Collection da Room. | `tool` (a confirmar no épico 4) | Tool | `action`, plugin, ferramenta (como nome da entidade) |
| Skill | Pacote reutilizável de instruções (nome, descrição, quando usar, instruções e recursos) que um agent usa. Não confundir com as skills de desenvolvimento em `.agents/skills/`. | `skill` (a definir no épico de Skills) | Skill | `habilidade` |
| Library | Área da interface com o que o workspace tem para os agents usarem: agents, Skills, Collections, Connections e Tools. | `library` | Library | biblioteca (como nome da área) |
| Manage | Área de administração do workspace, visível só para Owners: pessoas e convites, "All rooms", "Access log" e "Runs". | `manage` | Manage | `painel de administração`, Settings, Setup |
| Work | Área em que a pessoa trabalha: a lista das Rooms de que é membro e os chats pessoais. | `work` | Work | `Inbox`, Home |
| Metis | Agent pessoal de cada pessoa: conversa em privado, usa tudo a que ela tem acesso e prepara rascunhos. Nunca publica sozinho numa Room. | `metis` (a definir no épico do Metis) | Metis | `Copilot`, `assistente pessoal` |
| gate | Conferência obrigatória entre o run e a Room. A resposta do agent fica retida e só entra na conversa, inteira e uma única vez, depois de passar por ele. | módulo `gate`; etapas G0 a G5 no modelo de arquitetura | não aparece (a pessoa vê "… is writing…") | `guardrail`, `moderação`, filtro |
| citação | Referência, numa resposta de agent, ao documento de onde veio uma informação. Mostra o título e abre o documento na origem. | a definir no épico 2 | título do documento, com link | `fonte citada` |
| grant | Concessão de acesso de uma pessoa a uma Collection, feita por um Owner, pessoa por pessoa. | `grant`; eventos `access.granted` e `access.revoked` (a confirmar no épico 3) | a definir | `liberação de acesso`, compartilhamento, permissão (permissão é o que a Room pede) |
| suspensão | Estado do membro que perdeu acesso a uma Collection da Room: deixa de ver e de receber o conteúdo da Room até recuperar o acesso ou ser removido. Os runs que ele pediu continuam. | `room_member.status = 'suspended'` (proposto; as issues só fixaram `active`) | a definir | `banimento`, bloqueio |
| aprovação | Consentimento de um membro ativo da Room para um agent executar uma ação numa Tool externa. Vale 24 horas, expira como recusa e registra quem aprovou e quando. Um agent nunca aprova. | a definir no épico 4 | a definir | confirmação (é o diálogo de ações destrutivas), autorização (é a permissão de criar agents) |
| log de auditoria | Registro só de acréscimo de quem fez o quê no workspace: convidou, adicionou, concedeu, aprovou, parou um run, abriu uma Room como Owner. Não guarda texto de mensagens. Guardado por 12 meses por padrão. | tabela de auditoria (nome a definir); tipo `owner.room_opened` | "Access log" (aba de "All rooms", em Manage) | `trilha de auditoria`, `audit trail` |
| registro de acesso | Conta, data, hora e IP de cada login e sessão. Guardado por seis meses, separado e com acesso restrito, pendente de parecer jurídico. Não aparece na interface. | a definir | não aparece | `log de login` |
| mensagem | Evento da Room do tipo `message.posted`: o texto escrito por uma pessoa ou a resposta de um agent. O texto nunca vai para logs nem para a telemetria. | `message.posted` (payload `text`, `mentions`) | mensagem na conversa | `recado`, post, comentário |
| fonte | Serviço ou arquivo de onde o conteúdo vem (Notion, Google Drive, arquivo enviado). A fonte é ligada por uma Connection e recortada em Collections. | a definir no épico 2 | a definir | `origem de dados`, data source (vale só como termo técnico do núcleo de dados) |
| chat pessoal | Conversa privada de uma pessoa com o Metis e com agents, fora de qualquer Room. | a definir no épico do Metis | a definir | `DM`, chat privado |

## Como a checagem funciona

`pnpm check:glossary` (script `scripts/check-glossary.mjs`) procura os sinônimos entre crases em `AGENTS.md`, `README.md`, `.agents/`, `docs/`, `architecture/` e no código de `apps/`, `packages/` e `rust/`, por palavra inteira e sem diferenciar maiúsculas. Hoje ele só avisa e sai com sucesso. No CI, cada ocorrência vira um aviso no pull request.

Para passar a falhar, depois da aprovação: troque o script `check:glossary` do `package.json` para `node scripts/check-glossary.mjs --strict`, corrija ou justifique as ocorrências que restarem e tire o "proposta" do status acima, tudo no mesmo pull request.

## Termos a decidir

As fontes usam mais de um nome para a mesma coisa. A tabela acima já adota a recomendação; cada linha abaixo é uma pergunta de sim ou não para o fundador.

| # | Pergunta | O que as fontes dizem | Recomendação |
| --- | --- | --- | --- |
| 1 | O nome da entidade é **run**, e "execução" fica só como palavra comum? | As decisões dizem "run"; as issues alternam ("Registro de execuções e custo", "Limites e falhas de uma execução") e a tabela é `run`. A tela chama-se "Runs". | Sim: run. |
| 2 | Quem faz parte do workspace sem ser Owner é **member** no papel e "pessoa do workspace" no texto, e "membro" fica reservado para a Room? | A issue #10 diz "integrante"; outras dizem "pessoa do workspace"; o papel é `member` nos dois níveis e a interface mostra "Member" nos dois. | Sim. |
| 3 | O cargo mais alto do workspace chama-se **Owner** em definitivo? | A decisão que o criou diz que o nome é provisório; todas as issues e a interface já usam "Owner". | Sim: Owner. |
| 4 | **Citação** é só a referência a um documento de origem, e a linha que liga a resposta do agent ao pedido passa a se chamar "referência ao pedido" (`reply_to_seq`)? | A decisão sobre a Library usa "citação" para o documento de origem; a issue #19 usa "citação curta" para o trecho do pedido mostrado acima da resposta. | Sim. |
| 5 | **Registro de acesso** é só o de login e sessão (conta, data, hora e IP), e a abertura de uma Room por um Owner é uma entrada do log de auditoria, mostrada na aba "Access log"? | A decisão de registros usa "registro de acesso" para logins; a issue #21 usa "registro de acessos" e "histórico de acessos" para as aberturas de Room pelo Owner. | Sim. O nome da aba "Access log" pode ficar. |
| 6 | O nome é **log de auditoria**? | As issues dizem "registro de auditoria"; a decisão de registros diz "histórico de auditoria". | Sim: log de auditoria. |
| 7 | O nome é **gate**, sem variações? | Aparecem "gate", "gate de saída", "Room Output Gate" (nome do módulo no modelo de arquitetura) e "Output Checker" (uma etapa dele). | Sim: gate no texto; "Room Output Gate" só como nome do módulo. |
| 8 | O nome da entidade é **grant**, e "conceder acesso" fica como verbo no texto? | As decisões dizem "conceder acesso" e "concessão"; o modelo de arquitetura diz "grants". | Sim. |
| 9 | **agent** (em inglês) é sempre o do produto, e "agente" (em português) é sempre o agente de código que desenvolve o Ágora? | O `AGENTS.md` e as skills dizem "agentes" para quem escreve o código; uma issue chama o Metis de "agente pessoal". | Sim. |
| 10 | **Connection** é a ligação a um serviço externo e **fonte** é o serviço ou arquivo de onde o conteúdo vem, como dois conceitos? | As issues dizem "conectar fontes", "Connections do Notion" e "conexão" para a mesma tela; o modelo de arquitetura diz "data source". | Sim: dois conceitos. |
| 11 | O nome é **chat pessoal**? | As issues dizem "chat pessoal"; decisões mais antigas dizem "chat privado". | Sim: chat pessoal. |
| 12 | O nome é **log da Room**, e "log de eventos" fica como explicação? | As regras dizem "log de eventos de uma Room"; as issues dizem "log da Room" e "log de eventos". | Sim: log da Room. |
| 13 | Os estados da suspensão e da aprovação ganham nome no código só quando o épico correspondente for planejado? | Nenhuma issue publicada fixa esses nomes; o glossário marca "a definir". | Sim. |
