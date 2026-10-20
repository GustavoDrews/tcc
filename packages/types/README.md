# `@tcc/types`

Formatos TypeScript compartilhados para valores retornados por `EnergyRegistry`, incluindo
leituras de medidor, metadados de firmware e cobranças.

Inteiros sem sinal do Solidity usam `bigint`; valores `bytes32` usam strings
hex com prefixo `0x`. Exceção: `powerFactor` é `number` (`uint16` no contrato, 0 a 1000), o que contraria a
regra geral de usar `bigint` para valores on-chain; trocar o tipo afeta os consumidores e ficou como pendência.
Validação em tempo de execução e adaptadores de transporte ficam fora deste pacote.
