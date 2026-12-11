# Mãe 2: tarefas abertas sem trabalhar

Leitura direta de 10/12/2026: 39 perfis, 37 navegadores abertos, 16 trabalhando. Dezenove contas tinham `virtus_visit_stalled`, uma estava com a caixa de entrada incompleta, uma em cadastro e duas fechadas. As dezenove contas não tinham flags de ban, captcha, código ou senha pendente.

O heartbeat do Index comprovou 39 tarefas locais enfileiradas. Algumas visitas e postagens esperavam aproximadamente 71 minutos, com os workers vivos e consultando seus tickets. O Index ainda usava `cadastro-first-v3`: a escolha incondicional de novas respostas ocorria antes das visitas e postagens antigas, impedindo que estas chegassem à autoridade do CT. A proteção de visitas antigas do CT não alcança tarefas que permanecem na fila local.

A política `cadastro-first-fair-v4` mantém uma única solicitação ao CT por vez e permite várias cadeiras já concedidas. Humano, cadastro e coleta final urgente conservam precedência. Depois de duas concessões prioritárias, uma visita, abertura ou postagem esperando pelo menos cinco minutos ganha passagem. Respostas comuns não cancelam essa solicitação protegida. Durante a abertura inicial, a proteção favorece navegadores ainda não preparados. Nenhuma cadeira em uso é interrompida pela alternância.

O limite de cinco minutos habilita a proteção na seleção; não promete uma cadeira livre nesse prazo. Indisponibilidade física e operações ativas continuam sujeitos à capacidade real.

Dois testes novos falharam contra a política anterior. Após a correção, 60 testes passaram, incluindo concorrência entre workers, prioridade humana/cadastro, abertura inicial, cancelamento, devolução e seleção sob chegada contínua de respostas. A prova de execução e os estados das contas foram coletados separadamente no ambiente operacional.

## Cadastro sem conclusão

A inspeção de navegador, sob cadeira saudável, mostrou que Armando Ortiz (`belem-1796591800366`) e Arnaldo Guedes (`blumenau-1796421177474`) estavam no checkpoint `/checkpoint/828281030927956/`, com o aviso de atividade suspeita “proteja sua conta para continuar usando o Facebook” e o botão Continuar. Esse aviso não era reconhecido como entrada do fluxo de segurança; o cadastro expirava como `cookie_session_unconfirmed` sem identificar a exigência seguinte.

O detector passa a reconhecer esse aviso somente no checkpoint, com o texto de atividade suspeita e sem feed social. Avança pelo botão visível e habilitado e aguarda a próxima etapa. O aviso inicial não é marcado como ban, captcha, código ou senha rejeitada. Cinquenta testes de segurança e login passaram, incluindo o clique real do manipulador sobre um DOM de teste, botões desabilitados, texto dentro de conversa e persistência somente da exigência explícita seguinte.

Na validação ao vivo, a navegação também produziu `Execution context was destroyed`. A leitura agora tolera somente erros conhecidos de troca de contexto dentro de um prazo limitado. Se o clique navegar antes de receber seu ACK, o código aguarda a nova tela sem clicar novamente. Cada leitura exige cadeira saudável. Navegação que nunca termina permanece não confirmada, sem inventar restrição ou sucesso. A bateria conjunta de fila e autenticação passou em 84 testes.

A etapa seguinte observada no Arnaldo foi “Escolha uma forma de confirmar sua identidade”, oferecendo WhatsApp e SMS por controles de rádio. O detector reconhece as opções nesse checkpoint sem depender do título da etapa anterior. Texto solto sem controles, ou dentro de uma conversa, não confirma essa exigência. O replay do DOM das duas telas passou pelo clique real do manipulador e identificou ambos os canais; a bateria conjunta passou em 85 testes.

## Seguimento prolongado

A primeira recuperação chegou a 37 trabalhando, mas a observação continuada mostrou novas visitas atrasadas. Esse pico não foi aceito como estabilização. Também houve uma publicação nova confirmada e respostas confirmadas no CT.

A captura do Natan mostrou Marketplace aberto e um aviso de restauração de histórico retido no DOM de outra área. O detector anterior aceitava tamanho positivo mesmo em contêiner oculto ou recortado, causando `Node is either not clickable or not an Element`. O detector agora exige área pintada no viewport, sem ancestrais ocultos/inertes, respeitando o recorte dos contêineres e o alvo sob o ponto central. Testes reais de Chrome reproduziram o erro anterior e verificam que somente o botão da área visível é marcado.

O observador também pedia uma visita passiva imediatamente depois de uma abertura que acabara de validar a caixa. A primeira visita passa a contar seu intervalo desde essa validação, sem adiar uma abertura incompleta. O retorno humano publica sua validação atual enquanto ainda tem a cadeira, substituindo apenas evidência antiga de caixa incompleta; falhas mantêm a conta não confirmada.

Os registros do Natan também mostraram duas esperas de 20 segundos pelos cabeçalhos da consulta de localização `ip.oxylabs.io`, antes de a terceira tentativa responder. O Virtus precisa apenas de uma prova HTTPS de IP; agora usa `api.ipify.org` pelo mesmo túnel da cadeira, fonte já verificada pela saúde do celular. Os fluxos que precisam de ASN continuam com o endpoint original. Não há saída direta, remoção de TLS, aumento de capacidade ou aprovação sem prova. A bateria final desses ajustes passou em 94 testes.

## Carga sustentada

A coleta prolongada mostrou que alternar apenas pelo número de concessões não resolve todo o caso. Uma visita curta podia zerar o contador enquanto duas respostas ou postagens longas continuavam ativas; a próxima escolha preenchia a terceira cadeira com outro trabalho longo, deixando caixas antigas novamente atrasadas. Dois testes reproduziram esse cenário e a espera de uma recuperação recente atrás de respostas comuns.

A política `cadastro-first-fair-v5` considera também os trabalhos longos ainda ativos: com dois deles em execução e caixa esperando há pelo menos cinco minutos, a próxima seleção protege a caixa atrasada. Humano, cadastro e coleta final urgente continuam antes dessa proteção. Uma recuperação recente de abertura/caixa incompleta ganha uma admissão prioritária finita; não perde essa admissão para respostas comuns, mas continua sujeita à prioridade de cadastro e coleta final. Recuperações contam no limite de duas concessões, para não perpetuarem uma fila própria. Nenhuma cadeira em andamento é cortada.

Os testes preservam o contrato de uma única aquisição remota por servidor, vários trabalhos ativos, liberação/reconciliação, abertura inicial e isolamento de cadastro. A bateria conjunta passou em 103 testes. O ajuste complementar do detector de restrição de PIN também exclui áreas inertes/recortadas da interface; seu conjunto específico passou em 17 testes. Esses testes não substituem a confirmação da política carregada e a observação da frota após aplicar o pacote.
# Continuação: espera anterior ao lock da conta

Os registros reais de `profile_action_waiting` da Mãe 2 mostraram a conta
`goiania-1796916878827` retida por `delta-force-city-collect-task` por mais de
45 minutos. A tarefa aguardava admissão `observe`, enquanto novas coletas,
uma resposta e o comando humano aguardavam o mesmo lock. Cancelar a espera
somente dentro do comando humano não podia liberar seu antecessor.

O worker agora cancela admissões passivas ainda sem cadeira antes de entrar
no lock para uma resposta prioritária. Para humano/retorno, também cancela
pedidos locais ainda não concedidos e remove postagem ainda na fila.
Trabalhos com cadeira concedida continuam até a liberação normal. Coletas
de cidade duplicadas por conta são rejeitadas como em andamento, permitindo
ao CT retentar sem acumular cópias atrás de um timeout de IPC.

Quando a caixa está incompleta ou seu transporte foi reconciliado, a tarefa
de observação já existente pede a prioridade finita `warm` para conferir a
caixa. Isso evita depender de um observador que não pode iniciar enquanto
a fila interna está ocupada pela própria tarefa. Respostas e restrições
confirmadas não são promovidas para essa prioridade de recuperação.

Há testes com o lock e o turno reais para espera cancelada, cadeira ativa
preservada, coletas duplicadas e recuperação com fila ocupada. O teste de
admissão da recuperação falhou antes da mudança. A aplicação e a prova em
execução devem ser registradas após observar a Mãe 2.

## Prova do Robe e sincronização presa após reconexão

Na versão `f120195f`, uma resposta de `teresina-1796310269275` foi confirmada
no CT. O lote terminou com 40 navegadores, chegando a 38 trabalhando; as
três caixas que perderam transporte recuperaram-se automaticamente. Uma
conta nova entrou durante a observação e revelou outra condição: lista com
cinco conversas, sem loading, mas seis requisições pendentes de uma cadeira
anterior (idades de 382–386 segundos, conexão atual com 107 segundos). Duas
conferências mantiveram essa evidência sem forçar o contador.

A recuperação agora permite um único reload por cadeira nesse caso: depois
de ao menos 90 segundos de espera e 60 segundos sem mudança na lista,
rede recente, DOM completo e diagnósticos cobrindo todas as pendências,
todas anteriores à conexão atual. Não ignora requisições recentes, não
remove pendências para aprovar a caixa e repete toda a validação após o
reload. A regra existente de perda de cadeira continua impedindo o reload.

A tentativa do Robe `70c3537a-9922-4c85-be9d-e6d65964b620` terminou antes
de Chrome: `prove_timeout:http_headers`, cerca de 60 segundos na fase
`proof`, 539 bytes enviados e 2868 recebidos, nenhum efeito de publicação.
A admissão isolada só exige IP de saída, mas consultava um provedor de
geolocalização. Passa a usar a mesma prova HTTPS de IP já usada pelo Virtus,
através da cadeira concedida. O fluxo legado que verifica ASN mantém seu
endpoint e sua regra. TLS, concessão e encerramento da cadeira continuam
obrigatórios; a falha da prova continua impedindo abrir Chrome.

Os dois testes de reprodução falharam antes destas alterações.
