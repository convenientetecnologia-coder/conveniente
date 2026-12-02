# Robe V5 — cidades automáticas e persistentes

O V5 mantém o gerador de localizações, bairros e P/M/G do V4. A diferença é a atribuição persistente de cidades por conta. Selecionar V5 ativa a política automática; não existe configuração de quantidade de cidades por conta. O antigo campo `robe.v5CitiesPerAccount` é ignorado e não é salvo novamente. Os modos anteriores e o modo padrão continuam disponíveis.

## Ordem das prioridades

1. Cada cidade recebe pelo menos **3 contas distintas**. Com apenas 1 ou 2 contas aptas, todas cobrem todas as cidades e o painel informa a cobertura reduzida. Sem contas aptas, informa ausência de cobertura.
2. Cada conta participa, usando o **menor número total de vínculos conta–cidade** que cumpre a cobertura. A carga em quantidade de cidades fica equilibrada: a diferença entre contas é no máximo uma cidade. O objetivo final é uma cidade por conta.
3. Havendo contas além das três necessárias por cidade, os pesos do último bloco V4 distribuem esse excedente. Usa quantidades reais de localizações, não percentuais arredondados. As cotas contínuas são proporcionais aos pesos, limitadas ao mínimo de cobertura e ao total de contas. O arredondamento respeita a ordem dos pesos, minimiza mudanças nos totais anteriores e, depois, a distância da cota proporcional.
4. Definidas as cotas inteiras e a carga equilibrada, o fluxo de custo mínimo preserva o maior número possível de vínculos nas contas sobreviventes. Depois prefere contas de menor soma de pesos para receber cidades extras e preserva as cidades maiores nas contas atuais. O histórico da conta que retorna e uma chave determinística desempatarão as demais escolhas. Os custos usam `BigInt` para não misturar essas prioridades por aproximação numérica. Vínculos mantidos preservam sua ordem no card.

## Cálculo

Para N contas aptas e M cidades, quando ambos são positivos:

- R = min(3, N): cobertura mínima viável por cidade.
- S = max(N, M × R): menor total de vínculos que cobre as cidades e inclui cada conta.
- Cada conta recebe piso(S ÷ N) ou teto(S ÷ N) cidades.

Exemplos para 20 cidades:

| Contas aptas | Cidades por conta | Contas por cidade |
| ---: | ---: | --- |
| 1 ou 2 | 20 | Todas as contas disponíveis |
| 3 | 20 | 3 |
| 4 | 15 | 3 |
| 7 | 8 ou 9 | 3 |
| 20 | 3 | 3 |
| 30 | 2 | 3 |
| 60 | 1 | 3 |
| 200 | 1 | Pelo menos 3, excedentes distribuídos pelos pesos |

Quando S = M × R, todos os vínculos são necessários para a cobertura mínima. Nesse caso todas as cidades têm R contas: diferenciar as quantidades por peso exigiria aumentar as cidades por conta além do mínimo. O V5 conserva o mínimo e os pesos continuam orientando a frequência entre as cidades atribuídas. Não promete simultaneamente uma proporção de contas impossível e a menor quantidade de cidades por conta.

Exemplo de estabilidade: 18 contas/18 cidades usam 54 vínculos. Ao sair uma conta, apenas três sobreviventes recebem uma quarta cidade. No retorno, todas voltam a três cidades; o cálculo prefere transferir as cidades menores quando a cobertura permite. Não obriga a conta que retorna a recuperar exatamente seu mapa anterior se isso piorar essas prioridades.

## Reajuste e elegibilidade

Considera contas cadastradas com manifest legível, sem estado terminal pela política comum, sem login requerido, sem cadastro pendente e sem exigência de documento Marketplace pendente. Inclui todas as categorias de impedimento disponíveis para limpeza automática, mesmo quando a exclusão não está marcada. Código por email, telefone e WhatsApp usam a mesma categoria. Não confunde Chrome fechado, Virtus offline, cooldown ou espera de proxy com conta impedida. Se uma leitura de manifest falha temporariamente, preserva uma participação anteriormente conhecida.

## Documento Marketplace pendente

`marketplaceIdentity` separa o envio do documento da liberação. Um envio confirmado (automático ou humano) mantém `ID - sim` com a data, pausa novas postagens por 24 horas corridas e retira a conta da cobertura V5. Não encerra o navegador do Virtus nem exclui a conta. A virada do dia não libera cobertura. A migração usa o timestamp de envio já existente, sem iniciar 24 horas novas na instalação; um histórico sem prova de liberação exige uma conferência.

Passadas as 24 horas, a conta faz uma postagem de teste usando uma cidade configurada, preferindo sua cidade anterior. Essa postagem de recuperação não conta na cobertura. Guarda o ID exato do anúncio; na próxima postagem normal, após o cooldown já configurado, confere o anúncio anterior com no mínimo 15 minutos de idade. Não mantém uma cadeira por 15 minutos nem cria um temporizador extra para isso.

Uma exigência de identidade no anúncio de teste inicia o fluxo de ID novamente; se o envio for confirmado, começa outra pausa de 24 horas. Um card próprio carregado sem a exigência, ou dados positivos de anúncio próprio ativo, precisa ser confirmado em leituras consecutivas antes de liberar. Página ausente, incompleta, em análise, sem o anúncio exato, erro de conexão ou HTTP 200 isolado nunca liberam cobertura. Após conferir também que a postagem atual não apresenta nova ação, marca o estado liberado e o próximo cálculo V5 pode atribuir cidades à conta. Mantém o histórico do envio, sem reutilizá-lo como bloqueio depois de uma liberação confirmada.

Se o anúncio de teste antigo não puder ser confirmado, a postagem atual confirmada passa a ser o próximo teste. Isso mantém a recuperação andando mesmo quando um anúncio anterior foi removido, sem confundir falta de evidência com liberação. Contas pendentes entram e saem do mesmo conjunto de aptas usado para cadastro, banimento e retorno; não existe contrato especial de empréstimo entre duas contas.

O Index verifica o conjunto atual **a cada 5 segundos**, sem depender do dashboard, com nova leitura dos impedimentos. Cada escolha de postagem também relê o conjunto antes de atribuir uma localização; se aguardar a geração de um bloco, relê novamente depois da espera. Assim, entrada, retorno, remoção ou impedimento detectado provoca o reajuste no próximo ciclo, sem esperar uma postagem ou exclusão agendada. O próximo consumo/sincronização incorpora os pesos de um bloco novo. Uma ação já em execução não é redirecionada no meio; as proteções de segurança da própria ação continuam valendo.

O mapa, histórico limitado, créditos de seleção e ciclos por cidade persistem em `dados/robe_v2_queue.json`, dentro de `v5`, usando o mesmo lock entre processos e escrita atômica do V4. Não escreve em manifests. A assinatura depende das contas, cidades, pesos e versão da política. Reinícios e atualizações sem mudança desses dados preservam o mapa. O histórico inclui vínculos adicionados e removidos. O modal informa o cálculo automático e os cards mostram as cidades atribuídas.

## Seleção de postagens e limites das métricas

Cada cidade tem um ciclo limitado com os slots P/M/G e bairros do V4. A seleção só usa cidades atribuídas à conta. A frequência entre elas considera peso dividido pelo número de contas atribuídas, com créditos persistidos. Esgotar um ciclo repõe apenas esse ciclo, sem concatenar blocos ilimitadamente ou descartar os slots de outras cidades.

No V5 o arredondamento mantém no mínimo um slot por cidade configurada, transferindo de cidades com mais de um slot quando necessário. O bloco comporta pelo menos o número de cidades, inclusive quando todas as contas estão temporariamente em recuperação. Assim, uma cidade pequena não fica sem ciclo por arredondar seu peso para zero. Essa correção não altera o gerador FIFO V4.

Não aguarda a cidade que estiver na cabeça da antiga fila global. Uma conta de Florianópolis pode consumir e repor seu ciclo enquanto outras cidades ainda têm slots intactos. Ao consumir o último slot de qualquer cidade, solicita um novo bloco ao CT em segundo plano, sob a proteção de geração única e retentativa já existente. Enquanto o bloco novo não chega, usa o ciclo local dessa cidade, sem ficar sem localização ou aguardar as outras esgotarem. Para uma conta com várias cidades, a escolha usa rotação ponderada, em vez de um sorteio uniforme; os slots internos são os embaralhados pelo gerador V4. O cooldown continua individual e não bloqueia os ciclos de outras contas. A seleção real grava `robe_v5_slot_selected` na auditoria, com conta, cidade, tamanho, escopo e revisão da atribuição. A conclusão da publicação continua sendo confirmada separadamente.

Pesos orientam distribuição e frequência; cotas inteiras, vínculos estáveis e disponibilidades diferentes não garantem um percentual exato de publicações concluídas. O card mostra planejamento, não prova de postagem. O fluxo continua exigindo suas confirmações reais de publicação, ID e renovação; prompts e cadeiras de proxy não são alterados por esta política.

## Validação

Testes cobrem 200 contas/20 cidades com uma cidade por conta, cobertura com 1–7 contas, entrada e saída, todos os impedimentos, redução de cidades por conta, estabilidade, arredondamento monotônico, mudanças de pesos, serialização/reinício, concorrência do picker real, ciclos limitados e compatibilidade do FIFO V4. Um oráculo por enumeração compara mudanças com todas as soluções válidas em dois cenários pequenos. Há simulações sucessivas de pressão incluindo 100 contas/15 cidades. A interface é verificada em navegador isolado, sem alterar produção.
