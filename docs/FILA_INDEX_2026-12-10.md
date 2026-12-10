# Mãe 2: tarefas abertas sem trabalhar

Leitura direta de 10/12/2026: 39 perfis, 37 navegadores abertos, 16 trabalhando. Dezenove contas tinham `virtus_visit_stalled`, uma estava com a caixa de entrada incompleta, uma em cadastro e duas fechadas. As dezenove contas não tinham flags de ban, captcha, código ou senha pendente.

O heartbeat do Index comprovou 39 tarefas locais enfileiradas. Algumas visitas e postagens esperavam aproximadamente 71 minutos, com os workers vivos e consultando seus tickets. O Index ainda usava `cadastro-first-v3`: a escolha incondicional de novas respostas ocorria antes das visitas e postagens antigas, impedindo que estas chegassem à autoridade do CT. A proteção de visitas antigas do CT não alcança tarefas que permanecem na fila local.

A política `cadastro-first-fair-v4` mantém uma única solicitação ao CT por vez e permite várias cadeiras já concedidas. Humano, cadastro e coleta final urgente conservam precedência. Depois de duas concessões prioritárias, uma visita, abertura ou postagem esperando pelo menos cinco minutos ganha passagem. Respostas comuns não cancelam essa solicitação protegida. Durante a abertura inicial, a proteção favorece navegadores ainda não preparados. Nenhuma cadeira em uso é interrompida pela alternância.

O limite de cinco minutos habilita a proteção na seleção; não promete uma cadeira livre nesse prazo. Indisponibilidade física e operações ativas continuam sujeitos à capacidade real.

Dois testes novos falharam contra a política anterior. Após a correção, 60 testes passaram, incluindo concorrência entre workers, prioridade humana/cadastro, abertura inicial, cancelamento, devolução e seleção sob chegada contínua de respostas. A prova de execução e os estados das contas foram coletados separadamente no ambiente operacional.
