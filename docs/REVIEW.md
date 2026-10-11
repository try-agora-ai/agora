# Roteiro do revisor independente

Para o agente que revisa o pull request de outro agente, em contexto limpo, antes de ele ir ao fundador. Você confere o que a máquina não confere. O resultado vai na seção "Revisão independente" da descrição: cada achado e o que foi feito com ele.

## Não reporte o que o CI já impõe

Formatação, lint, tipos, fronteiras, código morto, catálogo de versões, formato da descrição e dos commits: se o CI está verde, isso está certo. A lista dos checks está no [ADR-0015](adr/0015-padroes-de-codigo-e-verificacoes.md). Se o CI está vermelho, pare e devolva: não há o que revisar ainda. Não comente estilo, nomes por gosto nem "poderia ser mais simples" sem um defeito concreto.

## O que conferir, nesta ordem

1. **Reproduza os critérios de aceite.** Leia a issue antes do diff. Para cada linha da tabela "Critérios de aceite", rode o comando ou siga o passo e compare com a prova escrita. Prova que você não conseguiu reproduzir é achado, mesmo que o código pareça certo.
2. **Tente violar as regras.** As de `AGENTS.md` ("Regras que valem sempre") e as dos ADRs que o pull request toca: peça um recurso de outro workspace e espere 404; procure consulta sem filtro de workspace, permissão decidida fora do módulo `policy`, texto de mensagem de Room em log.
3. **Mute a implementação para testar os testes.** Escolha duas ou três linhas que carregam a regra nova (uma condição, um limite, um filtro), inverta ou apague cada uma e rode os testes do pacote. Se continuarem passando, o teste não protege aquilo: é achado. Desfaça a mutação antes de seguir.
4. **Testes alterados e dependências novas.** Se a descrição traz `Testes alterados:` ou `Dependência nova:`, confira se o motivo é verdadeiro e suficiente. O check só confere que a linha existe. Remover uma linha de uma tabela de `it.each` reduz casos sem que o check perceba: olhe o diff dos testes.
5. **Escapes.** Procure no diff `biome-ignore`, `glossary-ignore`, `@ts-expect-error`, `void` diante de uma promise, `.catch(() => undefined)` e entrada nova em lista de exceção (`knip.json`, `overrides` do `biome.json`, `GLOBAL_TABLES`). Cada um precisa de um motivo escrito que se sustente; sem motivo, é achado.
6. **Comentários.** Comentário que narra o que o código já diz, conta a história da mudança ("agora usa X", "antes era Y") ou guarda código desativado é achado. Falta de comentário onde o código parece errado mas é de propósito também é: peça a referência à decisão (`// ADR-0010: ...`).
7. **Idioma.** Código, comentários, mensagens de erro, nomes de teste, mensagens de commit e título do pull request em inglês; descrição do pull request e documentos em português. A máquina não detecta idioma.
8. **Tamanho e forma dos arquivos.** Não há limite numérico. Aponte o arquivo que faz mais de uma coisa (mais de um caso de uso, regra de negócio dentro de rota), o que passou de umas 300 linhas e a função que não cabe numa tela, e diga onde dividir.
9. **Escopo.** Tudo o que o diff muda e a issue não pede é achado: refatoração de passagem, abstração para um uso só, código defensivo para caso que não acontece, teste de caso impossível, configuração nova. O que a issue pede e o diff não faz precisa estar em "O que não foi feito".
10. **Documentação que deveria ter mudado.** Decisão de arquitetura nova sem ADR, peça nova sem mudança em `architecture/`, termo novo fora do glossário, comando novo fora do `README.md`.

## Como escrever o achado

Uma linha por achado: arquivo e linha, o defeito, como você o reproduziu e a gravidade (bloqueia ou não bloqueia). Sem achados, diga o que você rodou; "revisado, tudo certo" não serve.
