# ADR 0011: Configuração de Wi-Fi adiada e dApp do Cliente intocado

**Status:** Proposto

> Os identificadores, rotas e arquivos citados são os da época, em inglês; a correspondência com os nomes atuais está na [ADR 0012](0012-identificadores-em-portugues.md).

## Contexto

Um fluxo de "ativação pelo cliente" (carteira e Wi-Fi no dApp do Cliente) foi considerado e retirado do escopo desta entrega.

## Decisão

Wi-Fi fica **fora do escopo**: sem firmware, sem telas, sem APIs, sem tabelas, sem chamados. Registrado só como **trabalho futuro** ("configuração de Wi-Fi dos medidores pelo cliente"), sem especificação. O dApp do Cliente permanece **idêntico** (`git diff` vazio em `apps/client/`); a associação da carteira do cliente continua feita pela distribuidora (`setMeterCustomer`/`proposeMeterCustomer`), e o cliente descobre seus medidores lendo o contrato.

## Consequências

- Nenhum teste de Wi-Fi existe.
- O mecanismo atual (rede compilada no firmware) segue como está.
- Se o trabalho futuro for retomado, precisa de um ADR e de uma especificação próprios.
