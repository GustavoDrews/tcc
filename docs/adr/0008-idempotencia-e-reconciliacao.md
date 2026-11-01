# ADR 0008: Idempotência e reconciliação de operações

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

Uma transação pode ser enviada e o cliente nunca saber (timeout, queda da API, nó fora). Reenviar às cegas duplicaria cobranças.

## Decisão

Toda escrita exige `Idempotency-Key` (por usuário; mesma chave com corpo diferente = 409). A transação assinada (nonce, hash, bytes) é gravada **antes** do envio, sob uma trava consultiva do PostgreSQL. Sem receipt a tempo, a operação fica `unknown` e **nunca** é reassinada; a reconciliação (ao consultar) confere o receipt, reenvia os mesmos bytes ou dá a operação como perdida. `chain_epoch` distingue cadeias recriadas.

## Consequências

- Um retry com a mesma chave devolve a mesma operação (verificado na pilha Docker: `nextMeterId` subiu uma vez).
- A reconciliação é preguiçosa (ao consultar), sem processo em segundo plano.
- Instância única da API por premissa de operação.
