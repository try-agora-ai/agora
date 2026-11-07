# ADR-0103: Library compõe o cadastro do workspace com Company e General

Status: proposta
Data: 2026-11-07
Origem: #909, revisão independente
Substitui: em parte o ADR-0029, somente o módulo que expõe a composição do cadastro

## Contexto

O cadastro precisa gravar workspace, Owner, Company e General na mesma transação. Company pertence a `library`, que já depende de `rooms` para auditoria e vínculos (ADR-0045/0047). Manter a composição em `rooms`, como determina o ADR-0029, exigiria a dependência inversa e um ciclo.

## Decisão

- `library` expõe `createWorkspaceWithDefaultRoom`, preservando a assinatura pública. A rota de cadastro chama essa composição.
- `identity.createWorkspace` continua dono da transação de workspace e Owner; seu callback recebe a mesma transação para inicializar Company e chamar `rooms.startDefaultRoom`, que grava General e seu admin.
- A direção é `library → identity` e `library → rooms`; `rooms` não importa `library`. Aceitar convites continua em `rooms.acceptInviteIntoDefaultRoom`. As demais garantias do ADR-0029 permanecem.

## Alternativas rejeitadas

- **Compor em Rooms:** introduz o ciclo com Library, que é dona da Company.
- **Criar Company depois do cadastro:** uma falha deixaria um workspace novo sem sua Collection inicial.
- **Mover Company para Identity:** mistura a entidade de conhecimento com identidade e inverte a dependência existente.

## Consequências

O cadastro preserva uma única transação e as fronteiras dos módulos. A operação mantém o nome público por compatibilidade, embora também inicialize Company.

## Como é conferido

`company-collection.int.test.ts`, `default-room.int.test.ts` e `collections.routes.int.test.ts` conferem os resultados e o isolamento. `check:boundaries` e a revisão conferem os imports; `arch:validate` confere o modelo das relações.

## Quando rever

Quando outro módulo precisar participar da inicialização do workspace.

## Em linguagem simples

Uma única operação prepara a empresa, sua Company e a General. Se uma parte falhar, nenhuma fica pela metade. A organização do código muda para que o conhecimento e as conversas continuem com seus responsáveis atuais.
