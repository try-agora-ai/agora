# ADR-0076: Assinaturas internas usam OAuth pelo pi e renovam em arquivo persistente

Status: proposta
Data: 2026-10-30
Origem: #611. Emendado pelo [ADR-0145](0145-tabela-de-precos-nossa-e-caminho-de-cobranca-do-run.md) (#1313): o caminho de cobrança passa a ser gravado no Run (`run.billing_path`).

## Contexto

O dogfood usa uma conta nossa por assinatura. O pi 1.1.0 oferece OAuth do Codex e da Anthropic; ambos giram o refresh token. O fundador aceita o risco contratual da Anthropic registrado na issue, só para uso interno e com conta dedicada.

## Decisão

- A API recebe apenas `SUBSCRIPTION_PROVIDERS` e a allowlist, nunca tokens. O worker recebe o JSON OAuth pelo ambiente. Um provider estático por assinatura, habilitado por flag e limitado aos workspaces configurados, tanto no catálogo quanto na execução.
- O pi renova sob a serialização do `CredentialStore`. O adaptador grava arquivos privados por provider, com fsync antes da substituição atômica, em volume persistente. A semente do ambiente só vale sem arquivo salvo. O worker com assinatura tem uma única réplica; a credencial não é usada em outro processo ou máquina.
- Credencial recusada e cota esgotada não repetem a chamada. Limite de taxa mantém as tentativas limitadas do Run. Nenhuma falha carrega texto do provedor.
- O custo equivalente de API segue nos tetos. Provider e cobrança (`api` ou `subscription`) ficam na telemetria do Run; não há coluna nova no banco. As renovações são contadas por provider e resultado.
- Uso externo encerra este caminho: Anthropic passa a API key. Não há tela, credencial por pessoa ou workspace, nem integração com o cofre.

## Alternativas rejeitadas

- **Só memória:** perder o refresh token girado impede o próximo login automático.
- **Cofre ou runtime de CLI:** ampliam o escopo sem ajudar o dogfood de uma conta.

## Consequências

O operador mantém um volume privado e backup atualizado; não restaura um token anterior ao último giro. Falha de gravação é contada como erro e mantém o par girado em memória para o processo seguir; exige corrigir o volume antes de reiniciar, pois um reinício sem o par durável pode exigir novo login. Arquivo corrompido é recusado, sem restaurar a semente. A Anthropic pode bloquear a conta dedicada sem aviso. O catálogo e o Run sem configuração continuam pela API.

## Como é conferido

`subscription-runtime.adapter.int.test.ts` usa servidores falsos e dois processos para verificar resposta, custo, giro, persistência, serialização, 401 e 429. `subscription-workspaces.adapter.int.test.ts` confere catálogo e geração com dois workspaces. Os testes de configuração e telemetria conferem partida e metadados sem tokens. Contas reais: [passo a passo](../subscription-models.md).

## Quando rever

Antes de uso externo, de mais de uma réplica ou de mais de uma conta por provider.

## Em linguagem simples

O workspace interno pode usar nossas assinaturas já pagas. O servidor guarda a renovação do login para continuar após reiniciar. Os tetos continuam contando o preço equivalente da API. A conta dedicada do Claude corre risco de bloqueio, aceito pelo fundador; clientes usarão API key.
