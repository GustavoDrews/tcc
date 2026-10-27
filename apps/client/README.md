# dApp do Cliente — Portal do Cliente

SPA React + TypeScript + Vite + viem, CSS puro. A aplicação não tem backend nem banco de dados: lê e envia transações para um endpoint JSON-RPC compatível com a chain ID `31337`. O desenvolvimento usa Anvil local; o build de demonstração pode apontar para o RPC Gateway da VPS.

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

## Ambiente Anvil local

```bash
anvil --chain-id 31337
cd contracts
ADMIN=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
forge script script/Deploy.s.sol:DeployScript --rpc-url http://127.0.0.1:8545 --sender $ADMIN --unlocked --slow --broadcast
ENERGY_REGISTRY_ADDRESS=<endereço implantado> forge script script/Seed.s.sol:SeedScript --rpc-url http://127.0.0.1:8545 --sender $ADMIN --unlocked --slow --broadcast
cd ../apps/client && npm run dev
```

No MetaMask, adicione a rede Anvil (RPC `http://127.0.0.1:8545`, Chain ID 31337, ETH) e importe uma conta de teste usando a chave de desenvolvimento exibida pelo Anvil local (contas 1–3 são os Clientes A, B e C do seed). Use essas chaves somente na chain local e nunca as registre em arquivos do projeto.

## Build de demonstração

Configure `VITE_ANVIL_RPC_URL` e `VITE_ENERGY_REGISTRY_ADDRESS` para a rede de destino antes do build. Em produção, o Dockerfile recebe esses valores como argumentos `VITE_*`; a URL do RPC público e o endereço do contrato não são secrets. O valor do contrato precisa existir na rede configurada, e a chain ID continua `31337`.

## Uso

1. Clique em "Conectar carteira" e escolha a conta de cliente no seletor da MetaMask.
2. Os medidores são descobertos on-chain: `customerForMeter(id)` varrido de `1` a `nextMeterId - 1` e filtrado pela carteira conectada.
3. As cobranças vêm de `getBillIdsForCustomer` + `getBill`. A tarifa exibida é a gravada em cada cobrança.
4. Em "Cobranças", clique em "Pagar" nas pendentes e confirme na MetaMask. Uma cobrança cancelada pela distribuidora aparece como "Cancelada", sem "Pagar" nem segunda via, e fica fora do total em aberto e da próxima cobrança; o pagamento dela é recusado antes de abrir a carteira (e o contrato também rejeitaria). A UI relê a cobrança após o recibo. A lista filtra por status e mês de referência e tem "Exportar para Excel" (CSV gerado no navegador, sem consulta nem transação); o histórico mensal do Consumo também pode ser exportado. Em "Medidor", dados de conferência (nº da leitura, versão em uso, códigos de autenticação) ficam em "Detalhes técnicos".
5. **Início**: consumo do mês e **próxima cobrança** (a em aberto de vencimento mais próximo: valor, vencimento, período e estado). Com mais de uma em aberto, o **total em aberto** aparece separado, com a quantidade, para a próxima cobrança não ser lida como a dívida inteira. Valores vêm de `summarizeBills` e `billState`.
6. "Segunda via" (na lista e no Início) abre a representação da cobrança existente montada com os dados já lidos (`src/bills/statement.ts`), no formato de fatura: **Ref. MM/AAAA** (mês da leitura atual, fuso `America/Sao_Paulo`) · total a pagar · vencimento; abaixo, leitura anterior | leitura atual | nº de dias | consumo. Em "Dados para conferência" ficam id, medidor, índices e `dataHash` das leituras de borda, consumo, tarifa da cobrança, valor, vencimento, status, contrato e chain ID. Quando a leitura final do período tem `tamperDetected = true`, a segunda via e a lista mostram "Violação" (o latch não volta, então a violação ocorreu durante ou antes do período). Não envia transação, não recalcula nem altera nada. "Imprimir / Salvar PDF" usa o diálogo de impressão do navegador. Não é boleto. Em cobranças em aberto, inclui um QR code com a requisição de pagamento EIP-681 (`ethereum:<contrato>@31337/payBill?uint256=<billId>&value=<amountWei>`, `paymentUri` em `statement.ts`); a wallet que lê o QR precisa alcançar o RPC da chain. Em cobranças pagas, o botão vira "Recibo": mesmo documento sem QR, com data do pagamento, carteira pagadora e hash da transação `payBill` (evento `BillPaid` via `eth_getLogs`, `findBillPaymentTx` em `src/blockchain/registry.ts`).
7. Valores de cobrança mostram o equivalente aproximado em R$ abaixo do ETH (início, lista e segunda via/recibo), com cotação de referência, fonte e horário. É só informativo: o valor devido e o QR continuam em ETH/wei, e sem cotação recente o documento sai só com o ETH. Política e limites: [`packages/ui/README.md`](../../packages/ui/README.md#cotação-ethbrl-equivalente-informativo).
8. **Atualizações** (`src/pages/Updates.tsx`, `src/updates/updates.ts`): nenhuma mudança de software ou de frequência de envio entra no medidor sem a aprovação do cliente. O menu mostra quantas decisões estão pendentes, e a Início exibe um aviso. Para cada medidor: versão atual e em uso, proposta com as notas da versão, **Aprovar**/**Recusar** com confirmação (`approveMeterFirmware`, `rejectMeterFirmware`, `approveMeterReportInterval`, `rejectMeterReportInterval`) e histórico on-chain das propostas e decisões. Atualização de segurança (nível maior que o vigente) não pode ser recusada: mostra o prazo do aviso de 7 dias e, ao fim dele, "Aplicar agora" (`enforceMeterFirmware`). O contrato confere que a carteira é a cliente do medidor; o prazo segue o horário do último bloco. Regras: [`docs/ota-remoto.md`](../../docs/ota-remoto.md#21-governança-e-consentimento-do-cliente).
9. **Registros** (`src/pages/Records.tsx`, `src/records/records.ts`): auditoria on-chain de cada leitura. Ver [Registros on-chain](#registros-on-chain).
10. Trocar de conta na MetaMask atualiza o dApp sem recarregar (`accountsChanged`). Contas ainda não autorizadas exigem novo clique em "Conectar carteira".

Carteira sem medidor associado vê "Nenhum medidor associado a esta carteira.".

## Rotas

| Caminho | Tela |
|---|---|
| `/` | Início |
| `/consumo` | Consumo |
| `/cobrancas` | Cobranças |
| `/medidor` | Medidor |
| `/registros` | Registros |
| `/atualizacoes` | Atualizações |

Cada tela tem um caminho próprio (`usePathRoute` de `@tcc/ui`, History API, sem roteador): o link pode ser aberto direto, atualizado (F5) e navegado com voltar/avançar. O caminho só escolhe a tela **depois** de conectar a carteira; não autoriza nada (as regras são do contrato) e não carrega IDs ou endereços. Caminho desconhecido mostra "Página não encontrada". Em produção, `docker/nginx/default.conf` devolve o `index.html` para qualquer caminho fora de `/assets/` (que responde 404 real); o Caddy só repassa o subdomínio e não precisou mudar.

## Testes

```bash
npm run build
npm test   # somente unitários
# unitários: lógica (*.test.ts), componentes com jsdom (*.test.tsx) e packages/ui.
# integração com Anvil + seed + `forge build` em contracts/ (paga a Bill #13; refaça o seed depois).
# Consumo mensal, segunda via, cotação, cobrança cancelada e registros on-chain implantam o próprio EnergyRegistry (src/test/anvil.ts).
# quote.integration.test.tsx usa um provedor de cotação HTTP local (src/test/quoteServer.ts), sem Internet.
# Falha se o nó não estiver acessível; nunca é ignorada em silêncio.
VITE_ANVIL_RPC_URL=http://127.0.0.1:18546 VITE_ENERGY_REGISTRY_ADDRESS=<endereço> npm run test:integration
```

## Registros on-chain

A tela **Registros** lista cada leitura do medidor com a localização dela na blockchain, para o cliente auditar o que foi gravado. Ela só faz leituras, sem transação.

- **Origem dos dados.**
  - Os campos da leitura vêm do contrato (`getReading`, já carregados na sessão).
  - O bloco e a transação vêm do evento `ReadingRecorded(meterId indexed, sequence indexed, timestamp, dataHash, tamperDetected)`, consultado via `eth_getLogs` (`loadReadingRecords` em `src/blockchain/registry.ts`).
  - O horário do bloco vem de `eth_getBlockByNumber`, com uma chamada por bloco distinto.
  - A consulta captura o bloco mais recente no início e usa esse número como limite (`toBlock`), então a janela não muda durante a leitura.
  - O contrato não mudou: a struct `Reading` não guarda o bloco, mas o evento já trazia a localização.
- **Associação.** Leitura e evento são casados pela `sequence`, nunca pela posição. As situações anormais aparecem como estados distintos:
  - **Registrado**: um evento, com código, horário e violação iguais aos da leitura.
  - **Não localizado**: a consulta não encontrou o evento. Isso **não** significa que a leitura nunca foi gravada.
  - **Inconsistente**: mais de um evento para a mesma sequência, evento com campos diferentes dos da leitura ou sequência repetida. Nesses casos, nenhum evento é escolhido.
  - Eventos sem leitura correspondente aparecem num aviso à parte.
  - Uma falha de RPC mostra "Falha de comunicação com o serviço" e "Tentar novamente". Ela nunca vira "não localizado".
- **Dois horários.**
  - *Medição* é o `timestamp` informado pelo medidor na leitura.
  - *Horário do bloco* é o `timestamp` atribuído pela rede ao bloco que contém a transação do Oracle. Não é o instante exato do envio.
- **Conferência do código (`dataHash`).**
  - O navegador recalcula `keccak256(abi.encode(meterId, timestamp, voltageMv, currentMa, activePowerMw, energyWh, powerFactor, sequence, tamperDetected))`, com os tipos `uint256 ×6, uint16, uint256, bool`, exatamente como `EnergyRegistry.computeDataHash`. Usa o `viem`, já instalado.
  - O resultado é comparado com o `dataHash` gravado e pode ser *Confere*, *Diverge* ou *Indisponível* (campo ausente ou não codificável; não conta como aprovação).
  - A equivalência tem dois testes:
    - um vetor fixo, com contador acima de 2^53, compartilhado entre `contracts/test/EnergyRegistry.t.sol` (`test_ComputeDataHashKnownVector`) e `src/records/records.test.ts`;
    - a suíte `src/records/records.integration.test.ts`, que compara com `computeDataHash` on-chain em transações reais.
  - **Limite:** o código conferido prova que os campos exibidos correspondem ao compromisso gravado. Não prova que a medição física estava correta, que os sensores estavam calibrados (o modo `REAL` continua bloqueado) nem que o dispositivo não foi adulterado.
- **Consumo no período.**
  - É o `energyWh` da leitura menos o `energyWh` da leitura anterior (ordem por `sequence`), em `bigint` e kWh com 3 casas (resolução de 1 Wh).
  - A primeira leitura mostra "—", porque não há leitura anterior; nenhuma leitura inicial é inventada.
  - Contador igual ao anterior dá 0 kWh.
  - Contador que diminui aparece como "Contador regrediu", nunca como consumo negativo. O contrato rejeita essa situação, então ela indicaria dados inconsistentes.
  - Lacunas de `sequence` são válidas (o contrato só exige que ela cresça).
- **Confirmações** = `blocoMaisRecente − blocoDaLeitura + 1` (o próprio bloco conta). No Anvil, operado pela distribuidora, isso mostra apenas quantos blocos vieram depois. **Não** é finalidade nem consenso descentralizado.
- **Dependência do RPC.** Os dados valem o que o nó consultado responde: localmente, o Anvil; na VPS, o RPC Gateway, que já libera `eth_blockNumber`, `eth_getLogs` e `eth_getBlockByNumber` e limita a 1200 req/min por IP.
- **Limite da consulta.**
  - Cada abertura da tela faz um `eth_getLogs` do bloco 0 ao mais recente e um `getBlock` por bloco com leitura. Com a cadência padrão de 24 h, isso dá cerca de 365 blocos por medidor por ano.
  - Paginar por faixas contíguas de blocos (`[from, to]`, sem sobreposição nem lacuna) passa a ser necessário se a rede impuser limite de faixa no `eth_getLogs` (comum em RPCs públicos) ou se o histórico chegar a milhares de leituras, ao se aproximar do limite por IP do gateway.
- A tabela filtra por estado do registro e da conferência e busca por bloco, transação ou código. "Exportar para Excel" gera o CSV com os hashes completos.

## Privacidade e limites

- Nenhum dado pessoal é guardado on-chain; o cliente é um endereço Ethereum. O endereço é pseudônimo, não anônimo: leituras, cobranças e pagamentos são públicos na blockchain.
- O frontend apenas restringe a experiência. A autoridade real é o contrato (`payBill` exige o cliente da cobrança e o valor exato).
- **Consumo mensal** (`src/consumption/monthly.ts`), agrupado no fuso fixo `America/Sao_Paulo`, independente do navegador:
  - `energyWh` é cumulativo. Consumo do mês = contador da última leitura do mês − contador da última leitura antes do mês. Leituras nunca são somadas.
  - Sem leitura anterior ao mês, a base é a primeira leitura do próprio mês e o mês é marcado como **parcial**. Mês sem nenhuma leitura fica sem valor (não 0), e o intervalo é contado no mês da leitura seguinte.
  - Não há interpolação: o intervalo que cruza a virada vai inteiro para o mês da leitura de fechamento. Com cadência de 24 h, isso desloca no máximo um dia de consumo entre meses vizinhos.
  - kWh com 3 casas (resolução de 1 Wh). A comparação com o mês anterior só aparece entre meses completos.
  - A tela de Consumo mostra, em uma única página: o consumo do mês em destaque (com comparação, período e última leitura ao lado), a evolução do mês em degraus e o histórico mensal (gráfico dos últimos 12 meses + tabela de todos os meses). Não há alternância "Ver dados em tabela": a série diária fica descrita em texto para leitores de tela, e a tabela mensal continua visível.
  - Todo o histórico de leituras é lido do contrato (aceitável a 1 leitura/dia; acima disso, buscar por faixa de índice).
