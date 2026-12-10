# Cadastro e cadeiras

O Index mantém um único pedido de cadeira pendente por servidor. Ações humanas
explícitas mantêm prioridade; cadastro vem antes de respostas automáticas,
visitas comuns, abertura passiva, postagem e manutenção. O CT aplica a mesma prioridade antes de equilibrar
servidores, considerando somente proxies disponíveis e autorizados para o tipo
de trabalho. Uma cadeira já concedida nunca é retirada para atender outro pedido.

Um cadastro aguardando na fila não cede para novas solicitações automáticas de
Virtus ou Robe. Uma solicitação automática ainda sem cadeira pode retornar à fila
para permitir a admissão do cadastro; operações que já receberam cadeira continuam.

Cada retentativa de cadastro tem seu próprio proprietário do lock do servidor.
Após receber a cadeira, o cadastro renova seu orçamento de lock antes de iniciar
a autenticação, sem tomar um lock pertencente a outra operação.

Falhas de prova de rede são tentadas até três vezes na mesma cadeira saudável.
Se a cadeira perder a conexão, a tentativa para e volta ao fluxo de recuperação.
Timeouts da prova e HTML temporário do CT são adiamentos técnicos; não esgotam
tentativas de cookies/senha. Respostas HTTP 401/403 continuam sendo rejeições.

Na atualização, cadastros encerrados por esses erros técnicos podem retornar uma
vez à fila. Uma admissão abandonada na etapa `waiting_proxy` antes do reinício
também pode retornar. A recuperação preserva os registros anteriores, o número
real de submissões da senha, as restrições de conta e o controle humano.
