# Ritmo de postagem por conta

Configuração do servidor: `dados/server_runtime_config.json`, seção `robe`.
O painel usa `GET/POST /api/server-config`. Todos os dias e horários usam
`America/Sao_Paulo`.

Os campos básicos existentes continuam sendo a fonte única:

| Regra | Campo | Padrão |
| --- | --- | --- |
| Janela habilitada ou postagem 24h | `robe.postingWindow.enabled` | `true` |
| Início e fim em minutos desde meia-noite | `robe.postingWindow.startMinute/endMinute` | `420/1380` |
| Cooldown básico em minutos | `robe.cooldownMinMinutes/cooldownMaxMinutes` | `150/250` |
| Anúncios básicos por rodada | `robe.postsPerBatchMin/postsPerBatchMax` | `3/10` |

Novas opções, editáveis separadamente no painel e no arquivo:

```json
{
  "robe": {
    "config_ritmo": {
      "ativo": true,
      "modo_leve_ativo": true,
      "modo_leve_dias_semana": ["domingo"],
      "modo_leve_chance_dias_normais": 15,
      "pular_disparo_ativo": true,
      "pular_disparo_chance": 10,
      "dayoff_ativo": true,
      "dayoff_chance": 4,
      "dayoff_min_minutos": 1200,
      "dayoff_max_minutos": 1440
    }
  }
}
```

O painel apresenta a faixa do day-off em horas, com teto de 24h; o arquivo
armazena minutos. A configuração acima é um exemplo de PATCH, não substitui
o restante do arquivo. Percentuais aceitam inteiros de 0 a 100 e atualizações
parciais preservam as outras opções.

## Ordem de decisão

1. Cooldown ainda ativo ou impedimento de segurança: aguardar, sem sortear novamente.
2. Fora da janela: não entrar na fila; calcular o próximo cooldown.
3. Dentro da janela: sortear day-off primeiro. Se escolhido, salvar 20–24h e
   limpar a marca de modo leve, sem executar outras roletas.
4. Se não caiu em day-off, sortear pulo. Se escolhido, calcular o próximo cooldown.
5. Se vai postar, sortear a quantidade básica. A marca de modo leve salva no
   ciclo anterior reduz para `max(1, floor(quantidade / 2))`.
6. Ao terminar a rodada, calcular o próximo cooldown. Nos dias marcados o modo
   leve é obrigatório neste cálculo; nos demais usa a chance configurada.
   Modo leve duplica o cooldown básico e salva a marca para a rodada seguinte.

Com janela desativada, a verificação de horário sempre permite o disparo;
as regras de day-off, pulo e modo leve continuam valendo. Com `ativo=false`,
as regras adicionais ficam desligadas; janela, cooldown e quantidade básica
continuam valendo. Prazos e decisões já escolhidos não são sorteados de novo
ao salvar configuração ou reiniciar.

Os percentuais são condicionais: com 4% de day-off, o pulo de 10% é sorteado
apenas nos 96% restantes. Não se soma simplesmente 4% + 10%.

## Estado e recuperação

O timestamp canônico permanece no `robeCooldownUntil` do manifesto da conta,
sem criar um segundo relógio. `robeRhythm.proxima_rodada_leve` armazena a marca
para a próxima rodada. Há somente uma decisão pendente/em execução e o último
evento por conta, sem histórico crescente no manifesto.

A decisão é persistida antes de entrar na fila. Esperar proxy ou reiniciar
antes da postagem reutiliza a decisão. Um processo novo que encontra uma
rodada interrompida agenda um novo cooldown, em vez de repetir o lote inteiro.
Falha de persistência não é registrada como sucesso e permite recuperação.

Os novos prazos são de relógio: continuam contando quando o Chrome fecha.
Os bloqueios independentes de ID, cadastro, segurança e rate limit permanecem
ativos e não são encurtados. As pausas afetam o Robe; o Virtus continua atendendo.

## Auditoria

O log `dados/perfis/<conta>/robe-step.log` recebe `robe_rhythm_decision`,
`robe_rhythm_started` e `robe_rhythm_next`. O evento de próximo prazo registra
o caminho, a quantidade quando aplicável, o timestamp `proximo_disparo_em`,
ISO UTC e horário local de São Paulo, além de `proxima_rodada_leve`.
Os logs seguem a rotação já existente. A cadência de interface, títulos P/M/G,
descrições, Coletor, login e transporte não são alterados por esta política.
