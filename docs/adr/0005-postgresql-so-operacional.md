# ADR 0005: PostgreSQL só para o que é operacional

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

Medidores, clientes, leituras e cobranças já são autoridade do contrato. Espelhá-los criaria um segundo estado que pode divergir da cadeia.

## Decisão

O banco guarda usuários, sessões, carteiras (só rótulo), operações pedidas e a auditoria. Dois papéis: o migrador (dono do esquema) e a aplicação (sem superusuário, só `INSERT`/`SELECT` na auditoria). Auditoria *append-only* por triggers. Migrações são job explícito; a API nunca migra ao subir.

## Consequências

- O portal lê o contrato direto do RPC (como antes) e não precisa do banco para isso.
- Um banco vazio não perde nenhum fato do negócio, só a trilha de quem pediu o quê.
- Sem indexador de eventos: o histórico de trocas de titular continua só nos eventos on-chain.
