# ADR 0006: Papel de operador no contrato e relayer

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

Com `owner` imutável e 16 funções `onlyOwner`, nenhuma outra conta opera o contrato. Dar a chave do owner à API violaria a restrição de custódia e daria poder total (pausar, autorizar Oracles, mudar tarifa).

## Decisão

Acrescentar ao `EnergyRegistry` um papel **de operador**, revogável pelo owner: `authorizedOperators`, `authorizeOperator`/`revokeOperator` (só owner), modificador `onlyOperator` (owner implícito) em **10** funções operacionais. `pause`, Oracles, `setDeviceIdentity`, `setTariff` e a lista de operadores continuam só do owner. A API assina localmente com uma chave **de operador**, separada, e só envia `eth_sendRawTransaction` por um RPC Gateway.

## Consequências

- Nova mudança de interface do contrato (aditiva): exige reimplantar; o histórico não migra (`docs/implantacao-e-migracao.md`).
- Custo medido: +2.181 gás por chamada de operador (uma leitura fria de armazenamento); runtime 12.687 → 13.489 bytes.
- Risco residual aceito: a chave do relayer é quente; o controle é a revogação on-chain e a trilha pública. `clearTamper` passa a ser do operador (motivo obrigatório em evento).
- Alternativa descartada: relayer com a chave do owner.
