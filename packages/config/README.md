# `@tcc/config`

Configuração de rede sem segredos, compartilhada pelo Client, pelo Distributor e pelos serviços.

A rede Anvil usa chain ID `31337`. Os dApps leem só `redes.anvil.urlRpc` (padrão quando `VITE_URL_RPC_ANVIL`
não é informado); o chain ID `31337` está fixo em `blockchain/config.ts` e `App.tsx` de cada app. Os endereços
de contrato ficam fora deste pacote porque cada deploy produz um endereço diferente.
