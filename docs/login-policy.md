# Entrada das contas

O interruptor `COOKIE_LOGIN_ENABLED` em `scripts/loginPolicy.js` está em `false`.
Cadastro, recuperação automática, atualização de credenciais e o botão **Refazer login** usam login e senha. Quando o Facebook solicita autenticação pelo aplicativo, o fluxo existente usa a chave 2FA da conta e confirma a sessão antes de liberar o trabalho.

Para reativar a entrada com cookies salvos, alterar somente esse interruptor para `true`, publicar e recarregar Index e workers. Os dados e o código de cookies foram preservados. O interruptor controla a importação de cookies para autenticar. A sessão normal do Chrome e o compartilhamento da sessão entre abas de trabalho continuam necessários.

Uma exigência de 2FA não é motivo para excluir a conta ou encerrar o cadastro como restrição terminal. Erros de autenticação permanecem sujeitos aos limites de tentativas. Ausência de chave ou de confirmação da sessão nunca representa login concluído.

O diagnóstico `build.authenticationPolicy` registra a política carregada no início de cada worker. `login_two_factor_verified` só é gravado após envio de código, confirmação da sessão e salvamento dos cookies atualizados. Esse evento não contém chave nem código de autenticação.
