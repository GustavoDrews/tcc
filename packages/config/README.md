# `@tcc/config`

Contém configurações de rede sem segredos, compartilhadas pelo Client, Distributor e pelos serviços.

A rede Anvil configurada usa chain ID `31337`. Os dApps leem só `networks.anvil.rpcUrl` (padrão quando
`VITE_ANVIL_RPC_URL` não é informado); o chain ID `31337` está fixo no código de `blockchain/config.ts` e
`App.tsx` de cada app. Os endereços de contrato ficam
fora deste pacote porque cada deploy pode produzir um endereço diferente.
