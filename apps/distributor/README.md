# dApp da distribuidora

SPA React + TypeScript + Vite + viem e CSS puro para consultar e administrar `EnergyRegistry`. O app não tem backend nem banco de dados; lê e envia transações por JSON-RPC na chain ID `31337`. Desenvolvimento local usa Anvil; o build de demonstração pode usar o RPC Gateway da VPS.

## Dependências

- Node.js e npm;
- Foundry (`forge` e `anvil`);
- MetaMask ou outra carteira injetada no navegador.

Instale as dependências da aplicação:

```sh
npm install
```

## Configuração

Crie o `.env.local` a partir do exemplo:

```sh
cp .env.example .env.local
```

Configure:

```dotenv
VITE_ANVIL_RPC_URL=http://127.0.0.1:8545
VITE_ENERGY_REGISTRY_ADDRESS=0x...
```

`VITE_ENERGY_REGISTRY_ADDRESS` é o endereço retornado pelo deploy local. Não configure private keys ou seed phrases no Vite, no código ou em arquivos `.env`.

## Anvil, deploy e dados locais

Terminal 1:

```sh
anvil --chain-id 31337
```

## Como montar o ambiente de demonstração local

Dados fictícios, somente no Anvil. Contas padrão públicas do Anvil: conta 0 = distribuidora/owner, contas 1, 2 e 3 = clientes A, B e C. Nenhuma private key é usada pelo repositório ou pelo app.

1. Iniciar Anvil (terminal 1): `anvil`
2. Fazer deploy (terminal 2, raiz do repositório):

```sh
cd contracts
ANVIL_ADMIN_ADDRESS=$(cast wallet address --mnemonic "test test test test test test test test test test test junk")
forge script script/Deploy.s.sol:DeployScript --rpc-url http://127.0.0.1:8545 \
  --sender "$ANVIL_ADMIN_ADDRESS" --unlocked --slow --broadcast
```

3. Executar `Seed.s.sol` com o endereço impresso no deploy (em um Anvil novo, o primeiro deploy é `0x5FbDB2315678afecb367f032d93F642f64180aa3`):

```sh
ENERGY_REGISTRY_ADDRESS=0x... forge script script/Seed.s.sol:SeedScript \
  --rpc-url http://127.0.0.1:8545 --sender "$ANVIL_ADMIN_ADDRESS" --unlocked --slow --broadcast
```

O seed cria 3 medidores (clientes A, B, C), leituras acumulativas (medidor 1: 10000 → 10130 → 10400 Wh; medidor 2: 50000 → 50180 Wh; medidor 3: 20000 → 20250 Wh), tarifa de 100 wei/Wh seguida de 150 wei/Wh e três cobranças pendentes: #1 = 13000 wei, #2 = 40500 wei, #3 = 27000 wei. O medidor 3 fica sem cobrança. Endereços de cliente podem ser trocados com `DEMO_CLIENT_A_ADDRESS`, `DEMO_CLIENT_B_ADDRESS` e `DEMO_CLIENT_C_ADDRESS`. O seed autoriza o owner como Oracle apenas no contrato local. Não executar em rede pública.

4. Copiar o endereço do EnergyRegistry: `cp .env.example .env` em `apps/distributor` e preencher `VITE_ENERGY_REGISTRY_ADDRESS`.
5. Iniciar o Vite: `npm run dev` em `apps/distributor`.
6. Configurar MetaMask: rede "Anvil local", RPC `http://127.0.0.1:8545`, Chain ID `31337`, moeda `ETH`.
7. Importar conta de teste: na MetaMask, importe a conta 0 pela private key pública de desenvolvimento exibida pelo próprio Anvil na inicialização (nunca em arquivos do repositório). Para o teste de cliente, importe a conta 1 (Cliente A).
8. Abrir `http://localhost:5173` ao executar Vite diretamente; no Compose local, usar `http://127.0.0.1:5174`. No ambiente de demonstração, usar a URL configurada para a aplicação.
9. Navegar: Dashboard (3 medidores ativos, cobranças pendentes, total pendente 80500 wei), Medidores, Consumo (130/270/180/250 Wh), Cobranças e Dispositivos. Com a conta de Cliente A, o app indica carteira diferente do owner e bloqueia ações administrativas; o contrato também as rejeitaria.

## Iniciar e conectar carteira

Na pasta `apps/distributor`:

```sh
npm run dev
```

Adicione a rede à carteira:

- Nome: Anvil local
- RPC: `http://127.0.0.1:8545`
- Chain ID: `31337`
- Moeda: `ETH`

Conecte a conta que implantou o contrato para habilitar as ações administrativas. O app identifica o `owner` on-chain e não troca a rede automaticamente. Para outra rede ou conta, a interface informa o estado e bloqueia transações administrativas.

## Testar

```sh
npm test
npm run build
```

Com Anvil e seed em execução, o teste de integração verifica consulta, criação/receipt de cobrança e rejeição de ação administrativa por outra carteira. Ele cria uma cobrança, então use um Anvil próprio (não o da stack) e refaça o seed depois. `npm test` roda só unitários; a integração falha se o nó não estiver acessível:

```sh
VITE_ANVIL_RPC_URL=http://127.0.0.1:18547 \
VITE_ENERGY_REGISTRY_ADDRESS=0x... \
npm run test:integration
```

Validação completa local: iniciar Anvil, implantar o contrato, executar o seed, iniciar o app e conferir dashboard, medidor, leituras, consumo em Wh, associação de cliente, tarifa e criação da cobrança pendente. As transações exibem hash e estado de confirmação. O app não implementa a interface de pagamento do cliente; `payBill` está preparado no contrato para ETH nativo.
