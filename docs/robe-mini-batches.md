# Lotes de postagem do Robe V5

O modo V5 continua responsável pela distribuição estável de cidades. O lote é uma configuração da postagem, sem novo modo V6.

## Proteção da pós-rotina

Exclusão e renovação pós-Robe têm configuração independente, agora com padrão de 35% e 1 a 2 itens cada. O orçamento compartilhado continua em 10 minutos e a cadência 8x não muda. Ambas recusam contas com menos de sete dias completos de cadastro, usando a mesma data do manifesto/nome fixo que o painel utiliza. Data desconhecida ou indisponível não autoriza manutenção. A renovação automática legada e a ação de renovar no worker respeitam a mesma proteção.

Um aviso visível de bloqueio temporário reconhece as duas ordens em português. O resultado `rate_limited` da pós-rotina e o código específico 1675004 da publicação persistem quarentena de quatro horas por conta. Novos anúncios e manutenção ficam impedidos durante esse prazo; Play não remove a quarentena. O Virtus mantém leitura e respostas, mas suas rotas auxiliares são puladas até expirar a marcação. Outros motivos de bloqueio mantêm suas regras próprias e um prazo independente mais longo não é encurtado. A quarentena aparece no painel e sobrevive à reinicialização.

O primeiro insucesso de autocomplete por formulário registra diagnóstico limitado de campo, opções e lista, sem alterar a seleção nem bloquear a localização. Isso permite separar uma sugestão realmente ausente de mudança no DOM.

## Configuração

Campos em `robe`, lidos e gravados por `/api/server-config`:

| Campo | Padrão | Regra |
| --- | --- | --- |
| `postsPerBatchMin` / `postsPerBatchMax` | 2 / 4 | Inteiros de 1 a 10, mínimo menor ou igual ao máximo |
| `postingWindow.enabled` | true | false permite iniciar lotes 24 horas |
| `postingWindow.startMinute` / `endMinute` | 420 / 1290 | 07:00 até 21:30, fim exclusivo, America/Sao_Paulo |
| `price.enabled` | true | false preenche sempre zero |
| `price.min` / `max` / `step` | 0 / 80 / 10 | Inteiros não negativos, passo positivo |
| `price.zeroWeightPercent` | 35 | Só se aplica quando o mínimo é zero; os outros valores dividem o restante igualmente |

Faixa 20 a 120 com passo 10 sorteia uniformemente 20, 30, ..., 120. A configuração não altera o cooldown já salvo. O cooldown passa a ser aplicado ao terminar o lote. A janela é verificada antes de enfileirar e depois da admissão; um lote já iniciado pode concluir após o fim da janela.

## Execução e confirmação

- Um navegador e uma reserva 5G por lote, com handoff exclusivo já existente da pasta da conta.
- A confirmação de cada anúncio é independente (`publish`, `publish_2`, ...). Resultado desconhecido interrompe o lote e preserva o número dos anúncios realmente confirmados.
- Após cada anúncio confirmado, grava metadados e consumo da foto original, executa a verificação de ID e retorna a `you/selling`. A próxima criação usa os controles da tela de venda na mesma aba.
- ID pendente, intervenção humana, conta pausada, conexão não saudável ou publicação sem confirmação interrompem a sequência. A reserva e o marcador da conta são liberados no fechamento do lote.
- A pós-rotina de exclusão/renovação é executada uma vez, no fim do lote. Seus 10 minutos são compartilhados pelas duas rotinas. Renovação em massa, anúncio auxiliar e navegação final conservam seus próprios tetos existentes.
- O Virtus da mesma conta retoma depois do handoff de volta. O Virtus das outras contas segue no seu agendamento normal. Não há troca de pasta, cópia de cookies nem alteração no Coletor ou login.

## Cidades, portes e localização

O V5 alterna entre as cidades atribuídas à conta. O déficit ponderado reordena apenas slots existentes de P/M/G; um ciclo completo mantém as quantidades da frota no plano V4. Frota equilibrada permite P/M/G distintos; proporções desiguais podem exigir repetir um porte. Título e histórico usam o porte da pasta da foto efetivamente utilizada, inclusive no fallback.

`dados/robe_listing_history/<conta>.json` guarda título, ID quando confirmado, localização, cidade, porte, publicação, cliques observados e última observação positiva. Expira publicações com mais de 30 dias em leitura/gravação. O histórico protetor de 48 horas permanece separado.

Ao ler cards, o vínculo por título normalizado e data só atualiza um anúncio quando não há ambiguidade. Contagem desconhecida não vira zero. Com evidência de clique, a seleção usa a cidade inteira: 80% para o grupo com clique observado e 20% para exploração. Sem um dos grupos, usa as candidatas disponíveis. Uma sugestão inválida é registrada e excluída apenas da tentativa atual; outra sugestão da mesma cidade é tentada sem reiniciar o formulário.

## Orçamento do proxy

O CT deve ser atualizado antes das Mães. A capability `publishBatches` confirma os limites suportados. A admissão inclui o tamanho sorteado e faz parte da chave de idempotência; pedidos legados sem lote mantêm o prazo anterior.

Prazo máximo autorizado do lote: N vezes (20 minutos de publicação + 7 minutos de ID + 5 minutos de preparação), mais 35 minutos de renovação legada, 15 minutos de anúncio auxiliar, 10 minutos de pós-rotina, 8 minutos de navegação final mais até 40 segundos de intervalo entre anúncios e 1 minuto de fechamento. São tetos para fases realmente habilitadas, sem espera obrigatória. Exemplo: quatro anúncios recebem até 199 minutos; o recurso é liberado assim que o trabalho termina. Heartbeat, saúde de transporte e watchdog por fase continuam ativos.

Uma admissão antiga retomada com outro tamanho é fechada antes de postar; a próxima tentativa solicita o lote correto. O prazo de um anúncio único não é reaproveitado para um lote maior.
