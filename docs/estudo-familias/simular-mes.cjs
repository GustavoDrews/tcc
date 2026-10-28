// Simula dois meses de operação de 3 famílias no EnergyRegistry real e mede gás e calldata de cada transação.
// Uso (a partir da raiz do repositório, com `forge build` em contracts/ e `npm ci` em apps/distributor):
//   anvil --port 18549 &
//   RPC_URL=http://127.0.0.1:18549 node docs/estudo-familias/simular-mes.cjs docs/estudo-familias/resultado.json
// Nunca use o Anvil de desenvolvimento (8545): o script avança o tempo da chain e alterna o automine.
const { join } = require("node:path");
const root = join(__dirname, "..", "..");
const path = join(root, "apps/distributor/node_modules/viem");
const { createPublicClient, createWalletClient, http, stringToHex, keccak256, toHex, parseEther } = require(path);
const { anvil } = require(path + "/chains");
const artifact = require(join(root, "contracts/out/EnergyRegistry.sol/EnergyRegistry.json"));
const { abi } = artifact; const bytecode = artifact.bytecode.object;
const RPC = process.env.RPC_URL ?? "http://127.0.0.1:18549";
const transport = http(RPC);
const pub = createPublicClient({ chain: anvil, transport, pollingInterval: 50 });
const rpc = (method, params = []) => pub.request({ method, params });

const DAY = 86400n;
const TARIFF = 86_000_000_000n; // wei/Wh do Seed (~R$ 1,04/kWh)
const families = [
  { name: "baixo", kwhMonth: 80, voltageMv: 220000n, pf: 950 },
  { name: "moderado", kwhMonth: 160, voltageMv: 220000n, pf: 920 },
  { name: "alto", kwhMonth: 450, voltageMv: 220000n, pf: 900 }
];
const rows = [];
function bytesInfo(hex) {
  const b = Buffer.from(hex.slice(2), "hex");
  let zero = 0; for (const x of b) if (x === 0) zero++;
  return { size: b.length, zero, nonzero: b.length - zero };
}
async function main() {
  const [owner, ...accts] = await rpc("eth_accounts");
  const w = (account) => createWalletClient({ account, chain: anvil, transport });
  const send = async (account, label, family, fn, args, value) => {
    const hash = await w(account).writeContract({ address: registry, abi, functionName: fn, args, value, chain: anvil });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${fn} reverteu`);
    const tx = await pub.getTransaction({ hash });
    rows.push({ label, family, fn, gas: r.gasUsed, ...bytesInfo(tx.input), effGasPrice: r.effectiveGasPrice });
    return r;
  };
  const dh = await w(owner).deployContract({ abi, bytecode, chain: anvil });
  const dr = await pub.waitForTransactionReceipt({ hash: dh });
  const registry = dr.contractAddress;
  rows.push({ label: "implantação", family: "-", fn: "deploy", gas: dr.gasUsed, size: 0, zero: 0, nonzero: 0 });
  globalThis.registry = registry;
  await send(owner, "setup", "-", "authorizeOracle", [owner]);
  await send(owner, "setup", "-", "registerFirmware", [10000n, keccak256(toHex("fw-1.0.0")), 1n, "Versão inicial"]);
  await send(owner, "setup", "-", "authorizeFirmware", [10000n]);
  await send(owner, "setup", "-", "setTariff", [TARIFF]);
  const block0 = await pub.getBlock();
  let t = block0.timestamp + 60n;
  const meters = [];
  for (const [i, f] of families.entries()) {
    const meterId = BigInt(i + 1);
    await send(owner, "cadastro", f.name, "registerMeter", [stringToHex(`ESP32-${f.name}`, { size: 32 }), keccak256(toHex(`id-${f.name}`))]);
    await send(owner, "cadastro", f.name, "setMeterFirmware", [meterId, 10000n]);
    await send(owner, "cadastro", f.name, "setMeterCustomer", [meterId, accts[i]]);
    await send(owner, "enrollment", f.name, "provisionDevice", [meterId, keccak256(toHex(`pk-${f.name}`))]);
    await send(owner, "versão em execução", f.name, "reportRunningFirmware", [meterId, 10000n]);
    meters.push({ f, meterId, customer: accts[i], energy: 1_234_567n * BigInt(i + 1), seq: 0n });
  }
  // 31 leituras consolidadas (dia 0 = leitura de abertura do mês, dias 1..30 = fim de cada período de 24 h).
  for (let day = 0; day <= 30; day++) {
    t += day === 0 ? 0n : DAY;
    await rpc("evm_setNextBlockTimestamp", [toHex(t)]);
    await rpc("evm_setAutomine", [false]);
    const hashes = [];
    for (const m of meters) {
      // Consumo diário com variação de ±20% (determinística), somando o total do mês.
      const daily = BigInt(Math.round((m.f.kwhMonth * 1000 / 30) * (1 + 0.2 * Math.sin(day * 1.7 + Number(m.meterId)))));
      if (day > 0) m.energy += daily;
      m.seq += 1n;
      const powerMw = BigInt(Math.round(m.f.kwhMonth * 1000 / 30 / 24 * 1000 * 1.0)) * 1n; // potência média aprox. em mW
      const currentMa = powerMw * 1000n / m.f.voltageMv;
      const vals = [m.meterId, t, m.f.voltageMv, currentMa, powerMw, m.energy, m.f.pf, m.seq, false];
      const dataHash = await pub.readContract({ address: registry, abi, functionName: "computeDataHash", args: vals });
      const hash = await w(owner).writeContract({ address: registry, abi, functionName: "recordReading", args: [...vals, dataHash], chain: anvil });
      hashes.push([hash, m]);
    }
    await rpc("evm_mine", []);
    await rpc("evm_setAutomine", [true]);
    for (const [hash, m] of hashes) {
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error("recordReading reverteu");
      const tx = await pub.getTransaction({ hash });
      rows.push({ label: day === 0 ? "leitura (primeira)" : "leitura", family: m.f.name, fn: "recordReading", gas: r.gasUsed, ...bytesInfo(tx.input), day });
    }
  }
  await rpc("evm_setNextBlockTimestamp", [toHex(t + 3600n)]);
  const due = t + 10n * DAY;
  for (const m of meters) {
    const r = await send(owner, "faturamento", m.f.name, "createBill", [m.meterId, 0n, 30n, due]);
    m.billId = BigInt(rows.filter((x) => x.fn === "createBill").length);
  }
  // Cancelamento + refaturamento (só na família moderada).
  const mod = meters[1];
  await send(owner, "correção", mod.f.name, "cancelBill", [mod.billId, "Tarifa aplicada errada"]);
  await send(owner, "correção", mod.f.name, "createBill", [mod.meterId, 0n, 30n, due]);
  mod.billId = 4n;
  for (const m of meters) {
    const bill = await pub.readContract({ address: registry, abi, functionName: "getBill", args: [m.billId] });
    m.bill = bill;
    await send(m.customer, "pagamento", m.f.name, "payBill", [m.billId], bill.amountWei);
  }
  // Segundo mês: 30 leituras e cobrança (30, 60), para medir o regime (sem efeitos da primeira escrita).
  for (let day = 31; day <= 60; day++) {
    t += DAY;
    await rpc("evm_setNextBlockTimestamp", [toHex(t)]);
    for (const m of meters) {
      const daily = BigInt(Math.round((m.f.kwhMonth * 1000 / 30) * (1 + 0.2 * Math.sin(day * 1.7 + Number(m.meterId)))));
      m.energy += daily; m.seq += 1n;
      const powerMw = BigInt(Math.round(m.f.kwhMonth * 1000 / 30 / 24 * 1000));
      const vals = [m.meterId, t, m.f.voltageMv, powerMw * 1000n / m.f.voltageMv, powerMw, m.energy, m.f.pf, m.seq, false];
      const dataHash = await pub.readContract({ address: registry, abi, functionName: "computeDataHash", args: vals });
      await rpc("evm_setAutomine", [true]);
      await send(owner, "leitura (mês 2)", m.f.name, "recordReading", [...vals, dataHash]);
      await rpc("evm_setNextBlockTimestamp", [toHex(t + BigInt(Number(m.meterId)))]);
    }
  }
  await rpc("evm_setNextBlockTimestamp", [toHex(t + 3600n)]);
  for (const m of meters) {
    await send(owner, "faturamento (mês 2)", m.f.name, "createBill", [m.meterId, 30n, 60n, t + 10n * DAY]);
    const ids = await pub.readContract({ address: registry, abi, functionName: "getBillIdsForMeter", args: [m.meterId] });
    const bill = await pub.readContract({ address: registry, abi, functionName: "getBill", args: [ids.at(-1)] });
    await send(m.customer, "pagamento (mês 2)", m.f.name, "payBill", [ids.at(-1)], bill.amountWei);
  }
  const out = { rows: rows.map((r) => ({ ...r, gas: r.gas.toString(), effGasPrice: undefined })),
    // Cobrança do 1º mês (a da família moderada é a refeita após o cancelamento).
    bills: meters.map((m) => ({ family: m.f.name, consumptionWh: m.bill.consumptionWh.toString(), amountWei: m.bill.amountWei.toString() })) };
  require("fs").writeFileSync(process.argv[2] ?? "resultado.json", JSON.stringify(out, null, 1));
  console.log("ok", rows.length);
}
main().catch((e) => { console.error(e); process.exit(1); });
