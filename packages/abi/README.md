# `@tcc/abi`

Source of truth is `contracts/src/EnergyRegistry.sol`.

Generate ABI after compiling contracts:

```sh
npm run generate --prefix packages/abi
```

Generated `EnergyRegistry.json` is a build artifact and should be regenerated
when the contract interface changes.
