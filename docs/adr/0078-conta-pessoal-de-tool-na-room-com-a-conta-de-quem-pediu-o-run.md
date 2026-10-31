# ADR-0078: A Tool instalada é de conta compartilhada ou pessoal; na pessoal, o run usa só a conta de quem o pediu, só o dono da conta aprova a escrita com ela, e o run pausa pedindo a conexão quando ela falta

Status: aceita (fundador, 2026-10-30); nota da #626 (2026-10-31): o pedido de conexão é uma aprovação de outro tipo (`approval.kind = 'account'`), e o workflow do run não muda. A espera pela aprovação já pausa a geração, devolve o lugar na agenda da Room, espera o sinal com prazo, retoma do mesmo passo pelo `continue()` do pi, executa a chamada uma vez e é parada pelo ADR-0071; um sinal e um estado próprios repetiriam tudo isso e pediriam `patched()` e replay novos. A conexão da própria conta aprova o pedido, por quem pediu o run, e só ela: ninguém o aprova à mão. O prazo é o da aprovação; vencido, conta como recusa, e o agent lê que a pessoa não conectou e responde sem a Tool. Quem pediu pode dispensar o pedido, que conta como recusa da mesma forma. Depois de conectar, uma leitura é chamada uma vez; uma escrita volta ao modelo, que pede a aprovação dela ao dono da conta. O pedido não conta como aprovação pendente de escrita na lista de Rooms
Data: 2026-10-30
Origem: #619, fatia 0 do épico #618. Registra as decisões D1, D2, D3 e D6 do épico, tomadas pelo fundador em 2026-10-30. Emenda os ADRs 0043, 0063, 0064, 0066 e 0069; usa o ADR-0077.

## Contexto

Hoje toda Tool é de conta compartilhada: uma Connection do workspace, uma credencial, e o `canUseToolInRoom` diz que a pessoal está fora (ADR-0064). O épico #4 excluía a conta pessoal na Room ("nunca; só no Metis"), porque o que se lê com a conta de uma pessoa fica visível a todos da Room. O fundador reviu essa regra em 2026-10-30 (D1): a conta pessoal entra na Room, como na Dust. Faltava decidir de quem é a credencial, quem a vê, quem aprova a escrita feita com ela e o que o run faz quando a pessoa ainda não conectou.

## Decisão

- **Modo da Tool.** O Owner escolhe, ao instalar, se a Tool é de conta compartilhada (uma conta do workspace, a que todos os agents usam) ou de conta pessoal (cada membro conecta a sua). O modo é da Tool instalada, não do servidor nem do agent; os nomes no código saem na #624.
- **O Owner sempre faz o primeiro OAuth (D3).** Mesmo na Tool pessoal, a conexão do workspace existe: guarda o cliente OAuth (ADR-0077) e lista as operações. Ela nunca é usada para executar uma operação de Tool pessoal.
- **Uma conta pessoal por pessoa e Tool.** A credencial é do workspace, da Tool e da pessoa, com a pessoa no dado associado da cifra (emenda do ADR-0043). A unicidade "uma credencial em uso por Connection" do ADR-0043 passa a ser por (workspace, Connection, pessoa), e a credencial da conexão do workspace é a que não tem pessoa: o token de A não decifra como de B nem de outro workspace. Reconectar substitui a conta da pessoa; não ficam várias, como na Dust.
- **Quem conecta e quem vê.** Conectar e desconectar é do próprio membro ativo que está no público da Tool, só para si (`canConnectOwnToolAccount`, no `policy`). Ninguém mais vê ou usa a conta de uma pessoa, nem o Owner: a conta de outra pessoa responde 404, como um recurso que não existe. O Owner vê só quantas pessoas conectaram. O membro vê as Tools pessoais que pode conectar e o estado da própria conta por rotas de membro, fora de `/library/tools`, que continua só do Owner (ADR-0063). Retirar a Tool retira todas as contas pessoais dela.
- **O run usa a conta de quem o pediu (emenda do ADR-0064).** Na Tool pessoal, a credencial é a de `run.requested_by`, que já é o `auth.userId` das activities. `canUseToolInRoom` passa a considerar o modo e se quem pediu tem conta conectada; nunca cai para a conta do workspace nem para a de outra pessoa. Um 401 ou 403 do servidor, ou um `invalid_grant` na renovação, marca para reconectar só a conta daquela pessoa.
- **O resultado fica visível na Room (D1).** O que o agent lê com a conta de quem pediu entra na Room como qualquer resultado de Tool (rotulado com a origem `tool`, ADR-0064), e a tela avisa isso na instalação e na conexão (desenho na #620).
- **Só o dono da conta aprova a escrita com ela (D2, emenda do ADR-0069).** Na Tool pessoal, `canDecideApproval` só permite quem pediu o run, que é o dono da conta usada; os demais membros veem o pedido e não decidem. A execução aprovada usa o token de quem pediu, relido em `executeAction`.
- **Pedido de conexão com pausa do run.** Quando o agent chama uma Tool pessoal que quem pediu ainda não conectou, a geração pausa como na aprovação (ADR-0069) e o run vira um pedido de conexão endereçado só a quem pediu: só essa pessoa vê "Connect your account" e só a conexão dela retoma. O run libera o agent e o lugar na agenda da Room (emenda do ADR-0066), espera o sinal da conexão com prazo e retoma do mesmo passo pelo `continue()` do pi, chamando a Tool uma vez. Prazo vencido, o agent responde sem a Tool. Parar o run durante a espera segue o ADR-0071. O workflow muda por `patched()`, e o replay dos históricos gravados prova o run de antes (#626). Antes da pausa, a #625 entrega o passo intermediário: sem conta, a Tool não vale naquele run e nada é chamado.
- **Auditoria e observabilidade.** Conectar e desconectar uma conta pessoal vão ao `audit_entry` só com ids (workspace, Tool, pessoa). Nunca token, conta ou corpo de resposta do provedor em log, span ou métrica.
- **Fora daqui:** triggers e agents agendados com conta pessoal (épico #529), revogação no provedor e conta pessoal no Metis (épico #5, que reaproveita este modelo).

## Alternativas rejeitadas

- **Conta pessoal só no Metis, como o épico #4 previa:** o fundador reviu a regra (D1); a Room mostra o resultado e a tela avisa.
- **Cair para a conta do workspace quando a pessoa não conectou:** o agent agiria em nome do Owner a pedido de outra pessoa. A Dust só faz isso para listar.
- **Qualquer membro ativo da Room aprova a escrita pessoal (a regra do ADR-0069):** alguém aprovaria uma ação feita com a conta de outra pessoa (D2).
- **O Owner vê ou desconecta a conta pessoal de alguém:** a conta é da pessoa; o Owner controla a Tool inteira, e retirá-la retira as contas.
- **Não pausar, só responder com o link para conectar:** a pessoa teria de pedir de novo; o épico pede retomar do mesmo passo.
- **Uma Connection por pessoa, cada uma com o próprio cliente OAuth:** repetiria o registro do cliente por pessoa (ADR-0077) e a configuração da Tool por pessoa.

## Consequências

- Mais fácil: cada pessoa age no serviço externo com o próprio acesso, e o serviço registra quem fez.
- Mais difícil: o run passa a depender de quem o pediu para saber que Tools valem; a agenda e a máquina do run ganham uma espera nova; o `policy` ganha regras de membro para Tools.
- Proibido: usar a conta de uma pessoa num run pedido por outra; mostrar a conta pessoal de alguém a outra pessoa, inclusive ao Owner; aprovar a escrita pessoal de outra pessoa.

## Como é conferido

Ainda não está no código. Entra por fatia, com dois workspaces em cada teste: o modo, a conta por pessoa, o 404 e o dado associado no cofre na #624; o run com a conta de quem pediu e a aprovação só pelo dono na #625; a pausa, a retomada, o prazo e o replay na #626; a prova contra contas reais na #627.

## Quando rever

Quando os triggers do épico #529 rodarem com conta pessoal, ou quando uma Room pedir que o resultado lido com a conta de alguém fique só com essa pessoa.

## Em linguagem simples

Algumas ferramentas, como o GitHub, fazem sentido com a conta de cada pessoa. Agora o Owner pode instalar uma ferramenta assim, e cada membro conecta a própria conta. Quando alguém pede algo a um agent, ele usa a conta de quem pediu; se ela ainda não conectou, o agent para, mostra "Connect your account" só para ela e continua de onde parou depois que ela conecta. Só a dona da conta aprova uma mudança feita com ela. O risco aceito é que o que o agent lê com a conta de alguém aparece para todos da Room, e a tela avisa isso.
