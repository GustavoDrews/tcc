# Pacotes compartilhados

Pacotes compartilhados pelo Client, Distributor e Oracle (o Oracle importa só `@tcc/abi`; `@tcc/config` e
`@tcc/types` aparecem no `package.json` dele, mas não são usados no código). `abi`, `config` e `types` são
neutros em relação a framework e limitados a dados e configuração voltados ao contrato.
`ui` é consumido só pelos dois dApps: não tem `node_modules` próprio. React, `lucide-react`
e viem vêm do app (`resolve.dedupe` no Vite e `preserveSymlinks` no tsconfig). Os testes
dele rodam no `npm test` de cada app.

| Pacote | Finalidade |
| --- | --- |
| `@tcc/abi` | ABI gerada a partir de `RegistroEnergia` |
| `@tcc/config` | Configuração de rede e contrato sem segredos |
| `@tcc/types` | Tipos TypeScript de domínio compartilhados |
| `@tcc/ui` | Design system dos dApps: tokens CSS, componentes React (tabela, diálogo, campos, status de transação), gráficos SVG e formatação sem ponto flutuante |

Private keys, credenciais de RPC, código do Oracle, código de firmware ou lógica de
aplicação não pertencem a estes pacotes.
