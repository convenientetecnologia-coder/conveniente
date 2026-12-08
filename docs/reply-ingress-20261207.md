# Respostas após espera por proxy

Uma chamada IPC expira em três minutos, mas a operação do worker pode continuar
esperando a cadeira ou o lock do perfil. As repetições estavam entrando no lock
antes de consultar o deduplicador da resposta, criando trabalho antigo na fila.

A admissão da resposta agora ocorre antes desse lock: somente uma chamada por
conta pode estar esperando ou executando. Outra chamada recebe a condição
transitória `delta_runtime_not_ready/account_reply_inflight`. A fila durável do
Edge continua responsável por ela. Isso não confirma envio, não elimina o
registro de entrega e não interrompe a tentativa já iniciada.

O histórico do turno guarda também o erro retornado pela ação; antes uma ação
incompleta podia ficar com motivo nulo.

Na Mãe 2, o mesmo cadastro abandonou repetidamente a fila central aos 30
segundos para ceder a uma visita. Recomeçar a solicitação perdia sua posição;
39 visitas também acumulavam espera. Uma operação agora pode ceder uma vez a
uma visita passiva. Depois conserva a posição até receber a cadeira. Uma
resposta pendente pode antecipar uma solicitação comum ainda sem cadeira;
ações que já receberam cadeira continuam até o encerramento. Coleta final
urgente e operador humano mantêm prioridade sobre respostas comuns.

Para uma inspeção explícita de uma conta já aberta, `login_remediate` aceita
`options.inspectOnly=true`. Esse ramo retorna antes de tocar no cadastro,
credenciais, flags ou orçamento de tentativas. Obtém ou reutiliza uma cadeira
saudável, lê a tela e captura um JPEG de até 180 kB. Não navega, clica ou declara
a caixa verificada. A resposta da chamada contém a observação; não há gravação
periódica de imagens nem novo histórico local de capturas.

Na leitura visual da Mãe 2 também apareceu a variante “Histórico de conversas
ausente / Restaurar agora”. A recuperação reconhece esse aviso e o anterior
“O histórico da conversa está faltando / Inserir PIN”, dentro do aviso real,
excluindo textos de mensagens. Após clicar uma vez, espera até 90 segundos pela
tela de PIN, conferindo a cadeira a cada leitura. Continua usando o handler de
PIN existente; não cria PIN nem declara sucesso por desaparecer um botão.
