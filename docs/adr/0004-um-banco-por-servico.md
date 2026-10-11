# ADR-0004: Cada serviço é dono do seu banco

Status: aceita; onde diz Redis, o servidor passou a ser o Valkey (ADR-0017)
Data: 2026-10-10
Origem: #6

## Contexto

O Ágora terá quatro serviços com dados próprios: a aplicação (API e worker de execução), os connectors, o núcleo de dados e o cofre de credenciais. Os dois últimos são em Rust. Se um serviço lê as tabelas de outro, mudar um schema quebra o vizinho sem aviso, e o isolamento do cofre deixa de existir.

## Decisão

- Cada serviço tem o seu banco Postgres e o conhece por uma variável de ambiente própria (`API_DATABASE_URL`, depois `CONNECTORS_DATABASE_URL` e as demais).
- Nenhum serviço lê ou grava nas tabelas de outro. Eles conversam por HTTP.
- No início todos os bancos ficam no mesmo servidor Postgres.
- A API e o worker de execução são o mesmo serviço para este fim: dividem o banco da aplicação por meio do pacote de domínio (ADR-0009).
- O Redis guarda só estado efêmero. A fonte da verdade é o Postgres.

## Alternativas rejeitadas

- **Um banco para tudo:** mais simples de operar, mas qualquer serviço alcança qualquer tabela, inclusive as credenciais.
- **Um servidor Postgres por serviço desde o início:** isola mais, e multiplica custo e operação antes de haver carga.
- **Schemas do Postgres no mesmo banco:** separa nomes, não separa acesso; uma consulta cruzada continua possível.

## Consequências

- Não existe `JOIN` entre dados de serviços diferentes. O que um serviço precisa do outro vem por uma chamada HTTP, atrás de uma porta em `packages/domain/src/ports/`.
- Separar os servidores depois é trocar o endereço na variável, sem mudar código.
- Uma operação que toca dois serviços não tem transação única: precisa ser idempotente.

## Como é conferido

- Hoje só existe um serviço com banco, a API, com o banco `agora_api`. A separação ainda não tem o que conferir.
- O que já existe: `apps/api/src/config.ts` exige `API_DATABASE_URL`; `docker/postgres/init/01-create-databases.sql` cria um banco por serviço; a regra do Biome impede `apps/api` de importar `pg` e `drizzle-orm` direto.
- "Nenhum serviço lê as tabelas de outro": só revisão, até existir o segundo serviço. Quando ele entrar, a conferência é cada serviço receber só a variável do próprio banco.

## Quando rever

Se uma funcionalidade exigir consistência imediata entre dados de dois serviços e a chamada HTTP não der conta, ou quando a carga pedir servidores separados.

## Em linguagem simples

Cada parte do sistema guarda os seus dados numa gaveta própria e pede às outras partes o que precisa, em vez de abrir a gaveta alheia. Isso protege, em especial, as senhas de acesso às ferramentas dos clientes. No começo todas as gavetas ficam no mesmo armário, para não pagar por vários. O risco é algumas consultas ficarem mais trabalhosas, porque os dados não se cruzam diretamente.
