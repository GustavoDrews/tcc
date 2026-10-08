# Shared packages

Packages shared by the Client, Distributor, and Oracle. They remain
framework-neutral and limited to contract-facing data and configuration.

| Package | Purpose |
| --- | --- |
| `@tcc/abi` | ABI generated from `EnergyRegistry` |
| `@tcc/config` | Non-secret network and contract configuration |
| `@tcc/types` | Shared TypeScript domain types |

No private keys, RPC credentials, Oracle code, firmware code, or application
logic belongs in these packages.
