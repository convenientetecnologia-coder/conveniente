# Robe V5 — distribuição persistente de cidades

O V5 usa o gerador de localizações, bairros, reforços e P/M/G do V4. A diferença é a autorização persistente de cidades para cada conta. Não altera prompts, login, publicação, ID, renovação ou a fila de proxies. Um vínculo conta–cidade não é uma cadeira de proxy.

## Prioridades e limites

1. Cada cidade tem pelo menos 3 contas aptas quando o servidor possui 3 ou mais contas. Com 1 ou 2 contas, usa todas e informa que a redundância está abaixo da meta. Sem contas aptas não afirma cobertura.
2. `robe.v5CitiesPerAccount` é o limite **desejado**, número inteiro positivo ou `all`. Padrão 3; selecionar V5 é optativo. Os modos anteriores e o modo padrão não mudam.
3. O limite máximo efetivo sobe apenas para atender à cobertura mínima. Só as contas necessárias recebem cidades extras. Ao entrar ou retornar uma conta, o sistema volta ao desejado assim que houver capacidade.
4. Dentro da capacidade, os pesos são as quantidades do bloco V4, sem usar percentuais arredondados. Os totais por cidade ficam entre piso e teto da cota proporcional contínua, limitada pelo mínimo de cobertura e pelo número de contas existentes. O arredondamento preserva a ordem dos pesos: uma cidade de peso maior não recebe menos contas que uma de peso menor. Na escolha das cotas inteiras, minimiza mudanças nos totais anteriores e depois a distância do arredondamento proporcional.
5. Entre as soluções que atendem a essas cotas e limites, fluxo de custo mínimo minimiza os vínculos novos nas contas sobreviventes. Depois prefere contas com menor soma de pesos para receber cidades extras e preservar as cidades de maior peso nas contas atuais. Assim, no retorno ou entrada de uma conta, as cidades menores são as primeiras candidatas à transferência, se a cobertura permitir. O histórico da conta que retorna e uma chave determinística servem para desempatar as demais escolhas. Os custos usam inteiros `BigInt` para preservar a ordem dessas prioridades sem mistura por aproximação numérica. Uma pequena mudança dentro do mesmo intervalo de arredondamento não força trocas. A ordem dos vínculos mantidos no card é preservada.

Para N contas, M cidades e limite desejado D (limitado a M):

- R = min(3, N), cobertura mínima viável por cidade.
- S = max(N × D, M × R), total de vínculos necessários.
- K = ceil(S ÷ N), máximo efetivo de cidades por conta.
- Cada conta recebe entre D e K cidades; não se cria N × K vínculos desnecessariamente quando o aumento foi automático.

Exemplo: 18 contas, 18 cidades, D=3 → 54 vínculos, 3 por cidade. Se uma conta sai, continuam necessários 54 vínculos: 14 contas ficam com 3 cidades e somente 3 recebem uma quarta cidade. O teste verifica a carga mínima possível dessas três receptoras. No retorno, todas voltam a três cidades, preservando as cidades mais pesadas quando há escolha; não é necessário obrigar a conta que voltou a recuperar exatamente o mapa anterior.

Quando todos os vínculos são consumidos pela cobertura mínima, não sobra capacidade para dar mais contas às cidades de maior peso. A tela explica essa limitação e sugere um limite maior. Ex.: 18 contas/18 cidades, D=3: todas as cidades têm 3 contas. Escolher D=4 permite distribuir 18 vínculos extras pelos pesos. A sugestão não altera o desejado silenciosamente.

## Elegibilidade e persistência

O conjunto considera contas cadastradas com manifest legível, sem estado terminal pela política comum, sem login requerido e sem cadastro pendente. Usa as flags persistidas; não remove contas apenas porque o Chrome está fechado, o Virtus está offline, existe cooldown ou a conta aguarda proxy. Falha transitória ao ler o manifest de uma conta previamente apta não equivale a banimento: preserva a participação conhecida.

O mapa, os históricos limitados, os créditos de seleção e os ciclos por cidade ficam em `dados/robe_v2_queue.json`, dentro de `v5`, usando o mesmo lock entre processos e escrita atômica do V4. Não se escreve diretamente em manifests. Reiniciar não muda a assinatura nem refaz as atribuições. A assinatura depende do conjunto de contas, cidades, pesos e limite desejado.

O painel sincroniza alterações de elegibilidade e exibe as cidades nos cards. A geração de um bloco novo atualiza os pesos no próximo consumo/sincronização. As listas e a recomendação no modal são atualizadas durante sua abertura. Os controles preservam o desejado, mesmo ao mostrar um máximo efetivo temporário maior.

## Seleção da postagem

Cada cidade tem um ciclo limitado contendo os slots P/M/G e bairros gerados pelo V4. A seleção fica restrita às cidades atribuídas à conta. A frequência entre essas cidades usa os pesos divididos pelo número de contas atribuídas, com créditos persistidos. Esgotar o ciclo de uma cidade repõe apenas aquele ciclo; não concatena blocos ilimitadamente nem descarta slots de outras cidades para encontrar um permitido.

Os pesos orientam a distribuição e a frequência; vínculos inteiros e contas com diferentes disponibilidades não permitem prometer um percentual exato de publicações concluídas. O card informa atribuições planejadas, não sucesso de postagem. O restante do fluxo continua exigindo as provas reais já existentes.

## Validação

Os testes cobrem cobertura, limites automáticos, retorno, estabilidade dentro do arredondamento, quantidades inteiras, serialização/reinício, concorrência pelo picker real, ciclos limitados, elegibilidade e compatibilidade do FIFO V4. Um oráculo por enumeração compara o número de alterações com todas as soluções válidas de um cenário pequeno. Há simulações de pressão incluindo 100 contas e 15 cidades e mudanças sucessivas de pesos/população.
