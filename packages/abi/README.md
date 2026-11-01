# `@tcc/abi`

A fonte de verdade é `contracts/src/RegistroEnergia.sol`.

Gere a ABI depois de compilar os contratos:

```sh
npm run generate --prefix packages/abi
```

`RegistroEnergia.json` é gerado a partir do contrato e versionado porque o
Oracle e os apps de browser o consomem. Regenere-o após alterar a interface
pública do contrato, depois revise e commite o JSON atualizado junto com o código relacionado.
