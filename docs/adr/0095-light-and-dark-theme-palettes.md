# ADR-0095: Duas paletas completas com preferência no navegador

Status: aceita (2026-11-05)
Data: 2026-11-05
Origem: #855, decisão explícita do fundador

## Contexto

A interface combinava páginas claras, sidebar escura e popups com uma paleta exclusiva (#716). O fundador pediu temas claro e escuro completos, com escolha local e Sistema como padrão, sem mostrar uma cor incorreta ao abrir. A landing page e a preferência na conta ficam fora do escopo.

## Decisão

- A restrição ao modo Light do ADR-0065 passa a admitir exatamente Light e Dark. A biblioteca gerada declara os dois valores de cada papel de cor; `check:tokens` compara `:root` com Light e `[data-theme="dark"]` com Dark nos dois sentidos. Fontes, medidas e raios continuam compartilhados e verificados.
- Componentes, sidebar e superfícies flutuantes usam os tokens do tema ativo. A paleta exclusiva de popups da #716 sai. O escuro parte do mineral `#202522`; o claro usa neutros da mesma família. Vermelho continua reservado a erro e ação destrutiva.
- A escolha Light, Dark ou System mora em `localStorage`, sob `agora:theme`. System é o padrão, inclusive para valor inválido ou armazenamento indisponível. Mudanças do sistema e da preferência em outra aba atualizam a tela; uma escolha explícita prevalece sobre o sistema.
- Um script clássico de mesma origem (`/theme.js`) bloqueia o parser no início do `head`, antes do CSS e do app. Ele define `[data-theme="dark"]` e `color-scheme` antes do primeiro desenho, sem liberar script inline na CSP. O app mantém a escolha durante a sessão, mesmo quando o navegador recusa salvá-la.
- A cena da marca mantém seus papéis próprios de texto e sombra sobre a pintura nos dois temas; não herda a cor da sidebar. A revisão visual no Chrome verifica legibilidade, sem reintroduzir as verificações de conformidade removidas pelo ADR-0089.

## Alternativas rejeitadas

- **Paleta escura só nos popups:** deixa a interface misturada e contraria a #855.
- **Aplicar o tema depois de montar React:** permite um primeiro desenho com a cor errada.
- **Script inline com CSP mais permissiva:** desnecessário para aplicar a preferência antes do desenho.
- **Salvar na conta ou adicionar biblioteca de temas:** fora do escopo; as APIs do navegador bastam.

## Consequências

Cada novo papel de cor exige valores Light e Dark na biblioteca e no CSS. Cores literais continuam fora dos componentes. A escolha não acompanha a pessoa em outro navegador. O script inicial e a sincronização do app precisam manter a mesma interpretação da preferência.

## Como é conferido

`Work.theme.test.tsx` confere escolha, persistência, Sistema, outra aba e armazenamento bloqueado. `theme-bootstrap.test.ts` executa o script real e confere sua posição bloqueante no documento. `scripts/check-tokens.test.mjs` cobre paridade, tokens ausentes e valores divergentes. `bun run check:tokens`, testes da web e capturas do Chrome em 1440 e 390 px completam a verificação.

## Quando rever

Quando houver preferência vinculada à conta, outro modo de cor ou mudança de CSP que impeça o script de mesma origem.

## Em linguagem simples

O app inteiro acompanha a escolha de tema de cada navegador. Por padrão segue o sistema, e a cor correta aparece desde a abertura. A escolha fica só naquele navegador, sem custo de servidor e sem publicação nesta entrega.
