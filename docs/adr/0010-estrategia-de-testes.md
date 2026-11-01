# ADR 0010: Estratégia de testes e isolamento

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

A API mexe com banco, cadeia e segredos; um teste não pode encostar em dados reais, e um teste de integração não pode "passar" por ser pulado.

## Decisão

Testes unitários sem infraestrutura e de integração com PostgreSQL e Anvil **reais e efêmeros**. `TEST_DATABASE_URL` (sem padrão; nome terminando em `_test`; host local) e `TEST_ANVIL_RPC_URL` (rejeita a porta 8545); sem elas a suíte falha. Banco novo por teste, clonado de um modelo migrado. O OpenAPI e a matriz RBAC versionados são conferidos por teste. Verificação manual em pilha Docker isolada, registrada em `docs/testes.md`.

## Consequências

- Rodar a suíte exige Docker (PostgreSQL) e Foundry (Anvil); o CI provê ambos.
- Nenhum teste antigo foi apagado sem justificativa e substituição (`docs/testes.md` §7).
- Limites declarados: sem navegador real e sem cobertura do front-end.
