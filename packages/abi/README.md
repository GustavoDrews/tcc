# `@tcc/abi`

Source of truth is `contracts/src/EnergyRegistry.sol`.

Generate ABI after compiling contracts:

```sh
npm run generate --prefix packages/abi
```

`EnergyRegistry.json` is generated from the contract and versioned because the
Oracle and browser apps consume it. Regenerate it after changing the public
contract interface, then review and commit the updated JSON with related code.
