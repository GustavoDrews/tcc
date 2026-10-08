# dApp do Cliente (local)

SPA React + TypeScript + Vite + viem, CSS puro. Roda somente contra o Anvil local (Chain ID 31337) com ETH fictício. Sem backend, banco ou serviços externos.

O cliente consulta seus medidores, consumo e cobranças e paga cobranças com `payBill(billId)` enviando exatamente `amountWei` em ETH nativo. Nenhuma função administrativa é exposta.

## Requisitos

- Node.js, Foundry (`anvil`, `forge`) e MetaMask.

## Configuração

```bash
cd apps/client
npm install
cp .env.example .env   # preencher VITE_ENERGY_REGISTRY_ADDRESS
```

Variáveis: `VITE_ANVIL_RPC_URL` (padrão `http://127.0.0.1:8545`) e `VITE_ENERGY_REGISTRY_ADDRESS`. Nunca coloque private keys no `.env`.

## Ambiente local

```bash
anvil --chain-id 31337
cd contracts
ADMIN=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
forge script script/Deploy.s.sol:DeployScript --rpc-url http://127.0.0.1:8545 --sender $ADMIN --unlocked --slow --broadcast
ENERGY_REGISTRY_ADDRESS=<endereço implantado> forge script script/Seed.s.sol:SeedScript --rpc-url http://127.0.0.1:8545 --sender $ADMIN --unlocked --slow --broadcast
cd ../apps/client && npm run dev
```

No MetaMask, adicione a rede Anvil (RPC `http://127.0.0.1:8545`, Chain ID 31337, ETH) e importe uma conta de teste usando a chave exibida no terminal do Anvil (contas 1–3 são os Clientes A, B e C do seed). Não registre essas chaves em arquivos do projeto.

## Uso

1. Clique em "Conectar carteira" e escolha a conta de cliente no seletor da MetaMask.
2. Os medidores são descobertos on-chain: `customerForMeter(id)` varrido de `1` a `nextMeterId - 1` e filtrado pela carteira conectada.
3. As cobranças vêm de `getBillIdsForCustomer` + `getBill`. A tarifa exibida é a gravada em cada cobrança.
4. Em "Cobranças", clique em "Pagar" nas pendentes e confirme na MetaMask. A UI relê a cobrança após o recibo.
5. Trocar de conta na MetaMask atualiza o dApp sem recarregar (`accountsChanged`). Contas ainda não autorizadas exigem novo clique em "Conectar carteira".

Carteira sem medidor associado vê "Nenhum medidor associado a esta carteira.".

## Testes

```bash
npm run build
npm test
# integração com Anvil + seed (paga a Bill #1; refaça o seed em um Anvil novo depois):
VITE_CLIENT_INTEGRATION=1 VITE_ENERGY_REGISTRY_ADDRESS=<endereço> npm test
```

## Privacidade e limites

- Nenhum dado pessoal é guardado on-chain; o cliente é um endereço Ethereum. O endereço é pseudônimo, não anônimo: leituras, cobranças e pagamentos são públicos na blockchain.
- O frontend apenas restringe a experiência. A autoridade real é o contrato (`payBill` exige o cliente da cobrança e o valor exato).
- Consumo é calculado no frontend como diferença de `energyWh` entre leituras consecutivas (Wh). Se o contador diminuir (reinício do ESP32), o trecho aparece como não calculável.
