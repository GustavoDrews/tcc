// Projeção de uma família (consumo moderado) em L2 e em chain própria.
// Gás e calldata vêm de resultado.json (v0.24.0, sem OTA) / estudo-consumo-familias.md §4; o resto são premissas declaradas.
const ETH_BRL = 12100;
const G = { read: 240236, create: 406918, pay: 88794 };
const CD = { read: 324, create: 132, pay: 36 };
const FATURA = 166.5;
const brl = (gas, gwei) => gas * gwei * 1e-9 * ETH_BRL;
const f = (x, d = 2) => x.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });

// L2: custo = gás de execução × preço L2 + bytes de calldata × custo de dados no L1 (R$/byte)
const L2 = [
  ["Otimista (blobs baratos)", 0.01, 0.00001],
  ["Típico", 0.05, 0.00004],
  ["Pessimista", 0.2, 0.00015],
];
const monthL2 = (reads, gwei, perByte) => {
  const gas = reads * G.read + G.create + G.pay;
  const bytes = reads * CD.read + CD.create + CD.pay;
  return { exec: brl(gas, gwei), data: bytes * perByte };
};
console.log("## L2 por mês (30 leituras)");
for (const [n, g, b] of L2) {
  const { exec, data } = monthL2(30, g, b);
  console.log(`| ${n} | ${g} | ${b} | ${f(exec)} | ${f(data)} | ${f(exec + data)} | ${f(((exec + data) / FATURA) * 100, 1)}% | ${f((exec + data) * 12)} | ${f((exec + data) * 60)} |`);
}
console.log("## L2 por intervalo (cenário típico)");
for (const [n, r] of [["24 h", 30], ["6 h", 120], ["1 h", 720], ["15 min", 2880]]) {
  const t = monthL2(r, 0.05, 0.00004), o = monthL2(r, 0.01, 0.00001), p = monthL2(r, 0.2, 0.00015);
  console.log(`| ${n} | ${r} | ${f(o.exec + o.data)} | ${f(t.exec + t.data)} | ${f(p.exec + p.data)} |`);
}
// referência L1 (2 gwei) e ancoragem
const l1 = brl(30 * G.read + G.create + G.pay, 2);
console.log("L1 2 gwei/mês", f(l1));

// Projeção 12 e 60 meses: transações, gás, estado
const txMes = 32, gasMes = 30 * G.read + G.create + G.pay, estadoKB = 9.2;
console.log("tx/mês", txMes, "gás/mês", gasMes, "12m:", txMes * 12, gasMes * 12, estadoKB * 12, "60m:", txMes * 60, gasMes * 60, estadoKB * 60);

// Chain própria: 4 validadores QBFT (3f+1, f=1); custo por nó é premissa
const sobrecarga = 3, discoGBmes = 0.5, nos = 4;
console.log("## Chain própria por família/mês");
for (const [N, nodeCost] of [[1000, 150], [10000, 150], [100000, 800], [1000000, 800]]) {
  const fixo = nos * nodeCost;
  const discoGB60 = (estadoKB * sobrecarga * 60 * N) / 1e6; // GB por nó ao fim de 5 anos
  const discoCusto = discoGB60 * discoGBmes * nos;           // R$/mês ao fim do ano 5
  const total = fixo + discoCusto;
  console.log(`| ${N} | ${fixo} | ${f(discoGB60, 1)} GB | ${f(discoCusto)} | ${f(total / N, 4)} | ${f(((total / N) / FATURA) * 100, 3)}% |`);
}
// vazão: 1 leitura/dia/medidor
for (const N of [1000, 100000, 1000000]) {
  const gasDia = N * G.read, tps = N / 86400;
  console.log(`vazão N=${N}: ${f(tps, 2)} tx/s, ${f(gasDia / 1e9, 2)} bi gás/dia, ${f((gasDia / 86400 / 15e6) * 100, 1)}% de 15M gás/s (30M/2s)`);
}
// ancoragem diária de uma raiz no L1/L2 (≈60 mil de gás)
for (const [n, g] of [["L1 2 gwei", 2], ["L2 0,05 gwei", 0.05]])
  console.log("âncora", n, "por mês", f(brl(60000, g) * 30));
// instalação (uma vez): ~392 mil de gás
const inst = 196310 + 48614 + 79060 + 68400; // registrarMedidor + setClienteMedidor + provisionarDispositivo + excedente da 1ª leitura
for (const [n, g] of [["L2 típico", 0.05], ["L1 2 gwei", 2]]) console.log("instalação", n, f(brl(inst, g)));
