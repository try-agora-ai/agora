# ADR-0109: O domínio de email da empresa é provado por um registro TXT, e um domínio verificado é de um único workspace

Status: proposta (#997)
Data: 2026-11-07
Origem: #997 (fatia 8 do épico #947), base do auto-join (fatia 9) e do SSO (fatia 11).

## Contexto

O auto-join e o SSO vão confiar no domínio do email de quem entra: quem tem `@acme.com` pode entrar no workspace da Acme, ou é mandado ao provedor de login dela. Antes disso, o workspace precisa provar que controla o domínio, e dois workspaces não podem reclamar o mesmo domínio, senão uma pessoa de fora poderia puxar para o seu workspace quem é da Acme. A Dust faz isso em Admin → Security → Domains, com um registro TXT no DNS.

## Decisão

- Em Manage → Security, o Owner adiciona um domínio, que fica pendente com um token aleatório só dele (24 bytes, em base64url). O registro a publicar no DNS do próprio domínio é `agora-domain-verification=<token>`. O token não é segredo: qualquer um o lê no DNS.
- Verificar é manual: o Owner pede, a API consulta os TXT do domínio e marca `verified_at` quando um deles é exatamente o registro do domínio. Nada verifica de novo sozinho; um domínio verificado responde como está, sem nova consulta. Rever periodicamente fica para quando o auto-join depender disso.
- A consulta passa por uma interface nossa, `DomainRecords.txt(domain)` em `ports/`, que devolve os registros, `[]` quando não há, e `null` quando o DNS não respondeu. A implementação usa `node:dns/promises` do próprio Node, sem dependência nova, com prazo curto (3 s, duas tentativas); os testes usam um fake com roteiro. A consulta fica fora de qualquer transação, e o papel e o domínio são lidos de novo depois dela (#153).
- A posse é decidida pelo banco: `workspace_domain` tem um índice único parcial em `domain` para as linhas ativas e verificadas. Domínio pendente pode existir em vários workspaces; o primeiro a verificar fica com ele, e o outro recebe `domain_unavailable`, inclusive sob concorrência. Adicionar um domínio já verificado em outro workspace também é recusado com `domain_unavailable`, por uma consulta que cruza workspaces de propósito (`dangerouslyIsDomainVerifiedAnywhere`) e só responde sim ou não: a resposta nunca diz qual workspace o tem.
- Domínios de email pessoal comuns (gmail.com, outlook.com, yahoo.com.br e outros da lista em `modules/security/personal-domains.ts`) são recusados com `personal_domain`: qualquer um tem endereço neles.
- Só o Owner lê e muda Security (`canManageSecurity`, no módulo `policy`); o Manager e o member recebem 403, como em Governance (ADR-0107). Domínio de outro workspace é 404.
- Remover marca a linha (ADR-0024) e libera o domínio. Adicionar, verificar e remover gravam `domain.added`, `domain.verified` e `domain.removed` no log de auditoria (`audit_entry`, com a coluna `domain`), que o Activity log (fatia 4) vai listar.

## Alternativas rejeitadas

- **Registro num subdomínio (`_agora-challenge.acme.com`):** evita poluir a raiz do domínio, mas pede um passo a mais a quem configura e foge do que a Dust e o Google pedem. Pode voltar se o registro na raiz incomodar clientes.
- **Verificar por email (um link para `admin@acme.com`):** prova só que alguém lê aquela caixa, e não serve ao SSO.
- **Biblioteca de DNS de terceiros:** o módulo do Node basta para ler TXT; uma dependência só se justificaria por DNS sobre HTTPS ou DNSSEC.
- **Recusar o domínio pendente em outro workspace:** deixaria qualquer um bloquear o domínio de outra empresa sem provar nada.

## Consequências

O auto-join e o SSO podem confiar em `workspace_domain` ativo e verificado. Quem perde a corrida pelo domínio sabe que outro workspace o tem, mas não qual. Uma empresa que deixa de controlar o domínio continua com ele verificado até um Owner o remover.

## Como é conferido

`can-manage-security.unit.test.ts` (tabela dos três papéis); `security/domains.int.test.ts` (adicionar, verificar e remover; TXT ausente, errado e DNS fora; domínio pessoal; domínio de outro workspace, inclusive em corrida; papéis e rebaixamento durante a consulta; dois workspaces; entradas do log de auditoria); `personal-domains.unit.test.ts`; `dns-domain-records.unit.test.ts`; `security.routes.int.test.ts`; `schema-migrations.unit.test.ts` (índices e constraint); `Security.test.tsx`.

## Quando rever

Quando o auto-join (fatia 9) ou o SSO (fatia 11) precisarem de reverificação periódica, ou se um cliente pedir o registro num subdomínio.

## Em linguagem simples

O Owner diz "nosso domínio é acme.com", e o Agora mostra um código para colocar no DNS. Quando o código aparece lá, o domínio fica verificado e passa a ser só daquele workspace. Ninguém mais consegue reclamar o mesmo domínio, e quem tenta não fica sabendo de quem ele é. Domínios de email pessoal, como gmail.com, não entram.
