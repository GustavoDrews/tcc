# Shared packages

Packages shared by future applications and services. This stage keeps them
framework-neutral and limited to contract-facing data.

| Package | Purpose |
| --- | --- |
| `@tcc/abi` | ABI generated from `EnergyRegistry` |
| `@tcc/config` | Non-secret network and contract configuration |
| `@tcc/types` | Shared TypeScript domain types |

No private keys, RPC credentials, Oracle code, firmware code, or application
logic belongs in these packages.
