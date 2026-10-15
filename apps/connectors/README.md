# apps/connectors (lugar reservado)

Aqui vai morar o worker de sincronização de fontes externas. Ele não existe ainda: a pasta só reserva o lugar e o nome.

O que já está decidido:

- É outro serviço, com o próprio banco Postgres e a própria variável de endereço (por exemplo `CONNECTORS_DATABASE_URL`). Ele não lê nem grava nas tabelas da API, e a API não lê as dele: os dois conversam por HTTP.
- No início o banco dele fica no mesmo servidor Postgres. Para criá-lo localmente, acrescente uma linha em `docker/postgres/init/01-create-databases.sql` e a variável em `.env.example`.
- Recebe a configuração por variáveis de ambiente e tem a própria imagem de contêiner.

Quando for criado, vira um pacote do workspace: basta um `package.json` nesta pasta, que o campo `workspaces` do `package.json` da raiz já cobre com `apps/*`.
