// Simula dois meses de operação de 3 famílias no RegistroEnergia real e mede gás e calldata de cada transação.
// Uso (a partir da raiz do repositório, com `forge build` em contracts/ e `npm ci` em apps/distributor):
//   anvil --port 18549 &
//   URL_RPC=http://127.0.0.1:18549 node docs/estudo-familias/simular-mes.cjs docs/estudo-familias/resultado.json
// Nunca use o Anvil de desenvolvimento (8545): o script avança o tempo da chain e alterna o automine.
// As chaves do JSON de saída (rows, label, family, fn...) ficam como no resultado.json gravado na v0.24.0.
const { join } = require("node:path");
const raiz = join(__dirname, "..", "..");
const caminhoViem = join(raiz, "apps/distributor/node_modules/viem");
const { createPublicClient, createWalletClient, http, stringToHex, keccak256, toHex } = require(caminhoViem);
const { anvil } = require(caminhoViem + "/chains");
const artefato = require(join(raiz, "contracts/out/RegistroEnergia.sol/RegistroEnergia.json"));
const { abi } = artefato; const bytecode = artefato.bytecode.object;
const RPC = process.env.URL_RPC ?? "http://127.0.0.1:18549";
const transport = http(RPC);
const leitor = createPublicClient({ chain: anvil, transport, pollingInterval: 50 });
const rpc = (method, params = []) => leitor.request({ method, params });

const DIA = 86400n;
const TARIFA = 86_000_000_000n; // wei/Wh do DadosIniciais (~R$ 1,04/kWh)
const familias = [
  { nome: "baixo", kwhMes: 80, tensaoMv: 220000n, fp: 950 },
  { nome: "moderado", kwhMes: 160, tensaoMv: 220000n, fp: 920 },
  { nome: "alto", kwhMes: 450, tensaoMv: 220000n, fp: 900 }
];
const linhas = [];
function infoBytes(hex) {
  const b = Buffer.from(hex.slice(2), "hex");
  let zeros = 0; for (const x of b) if (x === 0) zeros++;
  return { size: b.length, zero: zeros, nonzero: b.length - zeros };
}
async function main() {
  const [owner, ...contas] = await rpc("eth_accounts");
  const carteira = (account) => createWalletClient({ account, chain: anvil, transport });
  const enviar = async (account, rotulo, familia, funcao, args, value) => {
    const hash = await carteira(account).writeContract({ address: registro, abi, functionName: funcao, args, value, chain: anvil });
    const recibo = await leitor.waitForTransactionReceipt({ hash });
    if (recibo.status !== "success") throw new Error(`${funcao} reverteu`);
    const tx = await leitor.getTransaction({ hash });
    linhas.push({ label: rotulo, family: familia, fn: funcao, gas: recibo.gasUsed, ...infoBytes(tx.input), effGasPrice: recibo.effectiveGasPrice });
    return recibo;
  };
  const hashImplantacao = await carteira(owner).deployContract({ abi, bytecode, chain: anvil });
  const reciboImplantacao = await leitor.waitForTransactionReceipt({ hash: hashImplantacao });
  const registro = reciboImplantacao.contractAddress;
  linhas.push({ label: "implantação", family: "-", fn: "deploy", gas: reciboImplantacao.gasUsed, size: 0, zero: 0, nonzero: 0 });
  await enviar(owner, "setup", "-", "autorizarOracle", [owner]);
  await enviar(owner, "setup", "-", "setTarifa", [TARIFA]);
  const bloco0 = await leitor.getBlock();
  let t = bloco0.timestamp + 60n;
  const medidores = [];
  for (const [i, f] of familias.entries()) {
    const idMedidor = BigInt(i + 1);
    await enviar(owner, "cadastro", f.nome, "registrarMedidor", [stringToHex(`ESP32-${f.nome}`, { size: 32 }), keccak256(toHex(`id-${f.nome}`)), 10400n]);
    await enviar(owner, "cadastro", f.nome, "setClienteMedidor", [idMedidor, contas[i]]);
    await enviar(owner, "ativação", f.nome, "provisionarDispositivo", [idMedidor, keccak256(toHex(`pk-${f.nome}`))]);
    medidores.push({ f, idMedidor, cliente: contas[i], energia: 1_234_567n * BigInt(i + 1), sequencia: 0n });
  }
  // 31 leituras consolidadas (dia 0 = leitura de abertura do mês, dias 1..30 = fim de cada período de 24 h).
  for (let dia = 0; dia <= 30; dia++) {
    t += dia === 0 ? 0n : DIA;
    await rpc("evm_setNextBlockTimestamp", [toHex(t)]);
    await rpc("evm_setAutomine", [false]);
    const hashes = [];
    for (const m of medidores) {
      // Consumo diário com variação de ±20% (determinística), somando o total do mês.
      const diario = BigInt(Math.round((m.f.kwhMes * 1000 / 30) * (1 + 0.2 * Math.sin(dia * 1.7 + Number(m.idMedidor)))));
      if (dia > 0) m.energia += diario;
      m.sequencia += 1n;
      const potenciaMw = BigInt(Math.round(m.f.kwhMes * 1000 / 30 / 24 * 1000)); // potência média aproximada
      const correnteMa = potenciaMw * 1000n / m.f.tensaoMv;
      const valores = [m.idMedidor, t, m.f.tensaoMv, correnteMa, potenciaMw, m.energia, m.f.fp, m.sequencia, false];
      const hashDados = await leitor.readContract({ address: registro, abi, functionName: "calcularHashDados", args: valores });
      const hash = await carteira(owner).writeContract({ address: registro, abi, functionName: "registrarLeitura", args: [...valores, hashDados], chain: anvil });
      hashes.push([hash, m]);
    }
    await rpc("evm_mine", []);
    await rpc("evm_setAutomine", [true]);
    for (const [hash, m] of hashes) {
      const recibo = await leitor.waitForTransactionReceipt({ hash });
      if (recibo.status !== "success") throw new Error("registrarLeitura reverteu");
      const tx = await leitor.getTransaction({ hash });
      linhas.push({ label: dia === 0 ? "leitura (primeira)" : "leitura", family: m.f.nome, fn: "registrarLeitura", gas: recibo.gasUsed, ...infoBytes(tx.input), day: dia });
    }
  }
  await rpc("evm_setNextBlockTimestamp", [toHex(t + 3600n)]);
  const vencimento = t + 10n * DIA;
  for (const m of medidores) {
    await enviar(owner, "faturamento", m.f.nome, "criarCobranca", [m.idMedidor, 0n, 30n, vencimento]);
    m.idCobranca = BigInt(linhas.filter((x) => x.fn === "criarCobranca").length);
  }
  // Cancelamento + refaturamento (só na família moderada).
  const moderada = medidores[1];
  await enviar(owner, "correção", moderada.f.nome, "cancelarCobranca", [moderada.idCobranca, "Tarifa aplicada errada"]);
  await enviar(owner, "correção", moderada.f.nome, "criarCobranca", [moderada.idMedidor, 0n, 30n, vencimento]);
  moderada.idCobranca = 4n;
  for (const m of medidores) {
    const cobranca = await leitor.readContract({ address: registro, abi, functionName: "getCobranca", args: [m.idCobranca] });
    m.cobranca = cobranca;
    await enviar(m.cliente, "pagamento", m.f.nome, "pagarCobranca", [m.idCobranca], cobranca.valorWei);
  }
  // Segundo mês: 30 leituras e cobrança (30, 60), para medir o regime (sem efeitos da primeira escrita).
  for (let dia = 31; dia <= 60; dia++) {
    t += DIA;
    await rpc("evm_setNextBlockTimestamp", [toHex(t)]);
    for (const m of medidores) {
      const diario = BigInt(Math.round((m.f.kwhMes * 1000 / 30) * (1 + 0.2 * Math.sin(dia * 1.7 + Number(m.idMedidor)))));
      m.energia += diario; m.sequencia += 1n;
      const potenciaMw = BigInt(Math.round(m.f.kwhMes * 1000 / 30 / 24 * 1000));
      const valores = [m.idMedidor, t, m.f.tensaoMv, potenciaMw * 1000n / m.f.tensaoMv, potenciaMw, m.energia, m.f.fp, m.sequencia, false];
      const hashDados = await leitor.readContract({ address: registro, abi, functionName: "calcularHashDados", args: valores });
      await rpc("evm_setAutomine", [true]);
      await enviar(owner, "leitura (mês 2)", m.f.nome, "registrarLeitura", [...valores, hashDados]);
      await rpc("evm_setNextBlockTimestamp", [toHex(t + BigInt(Number(m.idMedidor)))]);
    }
  }
  await rpc("evm_setNextBlockTimestamp", [toHex(t + 3600n)]);
  for (const m of medidores) {
    await enviar(owner, "faturamento (mês 2)", m.f.nome, "criarCobranca", [m.idMedidor, 30n, 60n, t + 10n * DIA]);
    const ids = await leitor.readContract({ address: registro, abi, functionName: "getIdsCobrancasDoMedidor", args: [m.idMedidor] });
    const cobranca = await leitor.readContract({ address: registro, abi, functionName: "getCobranca", args: [ids.at(-1)] });
    await enviar(m.cliente, "pagamento (mês 2)", m.f.nome, "pagarCobranca", [ids.at(-1)], cobranca.valorWei);
  }
  const saida = { rows: linhas.map((l) => ({ ...l, gas: l.gas.toString(), effGasPrice: undefined })),
    // Cobrança do 1º mês (a da família moderada é a refeita após o cancelamento).
    bills: medidores.map((m) => ({ family: m.f.nome, consumptionWh: m.cobranca.consumoWh.toString(), amountWei: m.cobranca.valorWei.toString() })) };
  require("fs").writeFileSync(process.argv[2] ?? "resultado.json", JSON.stringify(saida, null, 1));
  console.log("ok", linhas.length);
}
main().catch((e) => { console.error(e); process.exit(1); });
