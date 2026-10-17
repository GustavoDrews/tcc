# `@tcc/types`

Formatos TypeScript compartilhados para valores retornados por `EnergyRegistry`, incluindo
leituras de medidor, metadados de firmware e cobranças.

Inteiros sem sinal do Solidity usam `bigint`; valores `bytes32` usam strings
hex com prefixo `0x`. Validação em tempo de execução e adaptadores de transporte
ficam fora deste pacote.
