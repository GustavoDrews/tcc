# `@tcc/types`

Tipos TypeScript dos valores retornados por `RegistroEnergia`: leituras, medidores, troca de cliente e
cobranças.

Inteiros sem sinal do Solidity usam `bigint`; `bytes32` usa string hex com prefixo `0x`. Exceção:
`fatorPotencia` é `number` (`uint16` no contrato, 0 a 1000), contra a regra geral de `bigint` para valores
on-chain; trocar o tipo afeta os consumidores e ficou como pendência. Validação em tempo de execução e
adaptadores de transporte ficam fora deste pacote.
