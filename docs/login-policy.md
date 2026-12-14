# Entrada das contas

O interruptor `COOKIE_LOGIN_ENABLED` em `scripts/loginPolicy.js` está em `true`.
Cadastro e recuperação primeiro conferem a sessão persistente do Chrome. Uma sessão autenticada não recebe cookies por cima: seus cookies atuais são salvos. Quando existe tela Continuar ou desafio 2FA, o fluxo continua dessa etapa. Somente um logout confirmado permite restaurar o jar salvo da própria conta; carregamento ou falha de transporte não comprovam rejeição de cookies. Depois seguem login, senha e o 2FA existente, quando solicitado.

O preparo de login remove somente `c_user` e `xs`. `datr`, `sb` e `fr` são preservados; uma renovação desses cookies enviada pelo próprio Facebook pode ser salva. Erros de leitura ou gravação não representam sessão confirmada. O interruptor continua disponível para suspender a restauração por cookies sem remover o código ou os dados.

Novos cadastros que recebem FP PC mantêm o UA, FP e anti-detect importados no manifesto. O formato do TXT e a interface de importação permanecem iguais. Perfis existentes não são migrados automaticamente. Virtus e Robe mantêm seus contextos da mesma conta; o coletor agora tem diretório por conta, fila limitada e um contexto ativo por worker. Isso isola contas, sem prometer equivalência física de dois computadores ou eliminar as verificações do Facebook.

Uma exigência de 2FA não é motivo para excluir a conta ou encerrar o cadastro como restrição terminal. Erros de autenticação permanecem sujeitos aos limites de tentativas. Ausência de chave ou de confirmação da sessão nunca representa login concluído.

O diagnóstico `build.authenticationPolicy` registra a política carregada no início de cada worker. `login_two_factor_verified` só é gravado após envio de código, confirmação da sessão e salvamento dos cookies atualizados. Esse evento não contém chave nem código de autenticação.
