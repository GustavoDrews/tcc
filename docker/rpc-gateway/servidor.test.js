import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { criarGateway, criarLimitador } from "./servidor.js";

function escutar(servidor) {
  return new Promise((resolve) => servidor.listen(0, "127.0.0.1", () => resolve(servidor.address().port)));
}

async function preparar(opcoes = {}) {
  const recebidos = [];
  const noAnvil = http.createServer((requisicao, resposta) => {
    const pedacos = [];
    requisicao.on("data", (c) => pedacos.push(c));
    requisicao.on("end", () => {
      const corpo = JSON.parse(Buffer.concat(pedacos).toString());
      recebidos.push(corpo);
      const responder = (item) => ({ jsonrpc: "2.0", id: item.id, result: `ok:${item.method}` });
      resposta.setHeader("content-type", "application/json");
      resposta.end(JSON.stringify(Array.isArray(corpo) ? corpo.map(responder) : responder(corpo)));
    });
  });
  const portaNo = await escutar(noAnvil);
  const gateway = criarGateway({
    urlDestino: `http://127.0.0.1:${portaNo}`,
    origensPermitidas: ["https://client.example"],
    ...opcoes,
  });
  const porta = await escutar(gateway);
  const chamar = (corpo, cabecalhos = {}) =>
    fetch(`http://127.0.0.1:${porta}/`, {
      method: "POST",
      headers: { "content-type": "application/json", ...cabecalhos },
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    });
  return { recebidos, chamar, porta, fechar: () => { noAnvil.closeAllConnections(); gateway.closeAllConnections(); noAnvil.close(); gateway.close(); } };
}

test("encaminha métodos permitidos", async (t) => {
  const ambiente = await preparar();
  t.after(ambiente.fechar);
  for (const metodo of ["eth_chainId", "eth_call", "eth_getLogs", "eth_sendRawTransaction", "eth_getTransactionReceipt", "eth_blockNumber"]) {
    const corpo = await (await ambiente.chamar({ jsonrpc: "2.0", id: 1, method: metodo, params: [] })).json();
    assert.equal(corpo.result, `ok:${metodo}`);
  }
});

test("bloqueia métodos administrativos e de conta desbloqueada", async (t) => {
  const ambiente = await preparar();
  t.after(ambiente.fechar);
  for (const metodo of ["anvil_setBalance", "anvil_impersonateAccount", "evm_mine", "evm_increaseTime", "debug_traceTransaction", "hardhat_reset", "eth_sendTransaction", "eth_sign", "personal_sign", "eth_accounts", ""]) {
    const corpo = await (await ambiente.chamar({ jsonrpc: "2.0", id: 7, method: metodo, params: [] })).json();
    assert.equal(corpo.error.code, -32601, metodo);
    assert.equal(corpo.id, 7);
  }
  assert.equal(ambiente.recebidos.length, 0);
});

test("lote: bloqueados nunca chegam ao nó e ordem é preservada", async (t) => {
  const ambiente = await preparar();
  t.after(ambiente.fechar);
  const corpo = await (await ambiente.chamar([
    { jsonrpc: "2.0", id: 1, method: "eth_chainId" },
    { jsonrpc: "2.0", id: 2, method: "evm_mine" },
    { jsonrpc: "2.0", id: 3, method: "eth_blockNumber" },
  ])).json();
  assert.equal(corpo[0].result, "ok:eth_chainId");
  assert.equal(corpo[1].error.code, -32601);
  assert.equal(corpo[2].result, "ok:eth_blockNumber");
  assert.deepEqual(ambiente.recebidos[0].map((i) => i.method), ["eth_chainId", "eth_blockNumber"]);
});

test("JSON inválido, lote vazio, corpo grande e método HTTP", async (t) => {
  const ambiente = await preparar();
  t.after(ambiente.fechar);
  assert.equal((await ambiente.chamar("{not json")).status, 400);
  assert.equal((await (await ambiente.chamar([])).json()).error.code, -32600);
  const grande = await ambiente.chamar({ jsonrpc: "2.0", id: 1, method: "eth_call", params: ["x".repeat(200 * 1024)] }).catch(() => null);
  assert.ok(grande === null || grande.status === 413);
  assert.equal((await fetch(`http://127.0.0.1:${ambiente.porta}/`)).status, 405);
  assert.equal((await fetch(`http://127.0.0.1:${ambiente.porta}/healthz`)).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${ambiente.porta}/outra`)).status, 404);
});

test("CORS restrito às origens configuradas", async (t) => {
  const ambiente = await preparar();
  t.after(ambiente.fechar);
  const ok = await ambiente.chamar({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }, { origin: "https://client.example" });
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://client.example");
  const negado = await ambiente.chamar({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }, { origin: "https://evil.example" });
  assert.equal(negado.status, 403);
  const previa = await fetch(`http://127.0.0.1:${ambiente.porta}/`, { method: "OPTIONS", headers: { origin: "https://client.example" } });
  assert.equal(previa.status, 204);
});

test("CORS permite extensões (chrome/moz) e bloqueia origens web arbitrárias", async (t) => {
  const ambiente = await preparar();
  t.after(ambiente.fechar);
  const chamar = (origin) => ambiente.chamar({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }, { origin });
  const chrome = `chrome-extension://${"a".repeat(32)}`;
  const moz = "moz-extension://0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
  for (const origin of [chrome, moz]) {
    const r = await chamar(origin);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("access-control-allow-origin"), origin);
  }
  const previa = await fetch(`http://127.0.0.1:${ambiente.porta}/`, { method: "OPTIONS", headers: { origin: chrome } });
  assert.equal(previa.status, 204);
  for (const origin of ["https://example.com", "https://attacker.example", "null", "chrome-extension://evil", "chrome-extension://" + "a".repeat(32) + ".evil.com", "moz-extension://x", "https://" + "a".repeat(32) + ".chrome-extension://"]) {
    const r = await chamar(origin);
    assert.equal(r.status, 403, origin);
    assert.equal(r.headers.get("access-control-allow-origin"), null);
  }
});

test("limite por IP: lote conta cada item e o excesso recebe 429 sem chegar ao nó", async (t) => {
  const { recebidos, chamar, fechar } = await preparar({ limitePorMinuto: 3 });
  t.after(fechar);
  const item = (id) => ({ jsonrpc: "2.0", id, method: "eth_chainId", params: [] });
  assert.equal((await chamar([item(1), item(2)])).status, 200);
  assert.equal((await chamar(item(3))).status, 200);
  const barrado = await chamar(item(4));
  assert.equal(barrado.status, 429);
  assert.equal(barrado.headers.get("retry-after"), "60");
  assert.equal((await barrado.json()).error.message, "limite de chamadas excedido");
  assert.equal(recebidos.length, 2);
});

test("limite por IP usa o X-Forwarded-For só com confiarProxy", async (t) => {
  const item = { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] };
  const confiavel = await preparar({ limitePorMinuto: 1, confiarProxy: true });
  t.after(confiavel.fechar);
  assert.equal((await confiavel.chamar(item, { "x-forwarded-for": "203.0.113.1" })).status, 200);
  assert.equal((await confiavel.chamar(item, { "x-forwarded-for": "203.0.113.1" })).status, 429);
  assert.equal((await confiavel.chamar(item, { "x-forwarded-for": "203.0.113.2" })).status, 200);

  // Sem proxy confiável, o cabeçalho é ignorado: trocar o valor não escapa do limite.
  const direto = await preparar({ limitePorMinuto: 1 });
  t.after(direto.fechar);
  assert.equal((await direto.chamar(item, { "x-forwarded-for": "203.0.113.1" })).status, 200);
  assert.equal((await direto.chamar(item, { "x-forwarded-for": "203.0.113.2" })).status, 429);
});

test("balde reabastece com o tempo", () => {
  let agora = 0;
  const consumir = criarLimitador({ porMinuto: 60, agora: () => agora });
  assert.equal(consumir("a", 60), true);
  assert.equal(consumir("a"), false);
  agora += 1000;
  assert.equal(consumir("a"), true);
  assert.equal(consumir("a"), false);
  assert.equal(consumir("b"), true);
});
