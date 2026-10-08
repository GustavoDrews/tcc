# `@tcc/config`

Contains non-secret network settings shared by the Client, Distributor, and services.

The configured Anvil network uses chain ID `31337`. Contract addresses stay
outside this package because each deployment can produce a different address.
