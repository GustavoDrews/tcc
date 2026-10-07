# `@tcc/types`

Shared TypeScript shapes for values returned by `EnergyRegistry`, including meter
readings, firmware metadata, and bills.

Unsigned Solidity integers use `bigint`; `bytes32` values use `0x`-prefixed
hex strings. Runtime validation and transport adapters are outside this
package.
