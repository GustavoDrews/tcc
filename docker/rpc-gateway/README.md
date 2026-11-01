# RPC Gateway

Proxy JSON-RPC entre os dApps (no navegador) e o Anvil na VPS. Existe só em `compose.vps.yaml`: localmente os dApps falam direto com o Anvil. Na VPS, o Anvil não tem porta pública e o Gateway é publicado pelo Caddy em `rpc.<domínio>` → `http://rpc-gateway:8080` (ver `docker/caddy/Caddyfile`).

Objetivo: impedir que o navegador use o RPC administrativo do Anvil (contas desbloqueadas, `anvil_*`, `debug_*`). As carteiras assinam localmente e enviam a transação já serializada por `eth_sendRawTransaction`.

## Comportamento (`servidor.js`)

| Requisição | Resposta |
|---|---|
| `GET /healthz` | 200 `{"estado":"ok"}` (healthcheck do Compose) |
| Caminho diferente de `/` | 404 `{"erro":"não encontrado"}` |
| `Origin` fora da lista | 403 `{"erro":"origem não permitida"}` |
| `OPTIONS /` | 204 com cabeçalhos CORS |
| Método HTTP diferente de `POST` | 405 `{"erro":"método não permitido"}` |
| JSON inválido | 400, erro JSON-RPC `-32700` |
| Método JSON-RPC fora da allowlist | 200 com erro JSON-RPC `-32601` `"método não permitido"` (o item nunca chega ao Anvil) |
| Corpo > 100 KB | 413 `{"erro":"payload grande demais"}` |
| Mais chamadas que o limite por IP | 429, erro JSON-RPC `-32005` `"limite de chamadas excedido"`, `Retry-After: 60` (não chega ao Anvil) |
| Nó indisponível ou sem resposta em 15 s | 502 `{"erro":"nó indisponível"}` |

- **Allowlist** (`METODOS_PERMITIDOS`): só leitura (`eth_call`, `eth_getLogs`, `eth_getBlockByNumber` etc.) mais `eth_sendRawTransaction`. Não inclui `eth_sendTransaction`, `eth_accounts`, `eth_sign*`, `anvil_*`, `evm_*` nem `debug_*`.
- **Lotes:** de 1 a 50 itens (fora disso, erro JSON-RPC `-32600` `"tamanho de lote inválido"`); os bloqueados são respondidos localmente e a ordem original é preservada.
- **Limite por IP:** balde de fichas de `LIMITE_POR_MINUTO` chamadas (padrão 1200, com rajada do mesmo tamanho); cada item de um lote conta como uma chamada. Folgado para os dApps (~100 chamadas por atualização do Distributor), mas barra inundações contra o Anvil, que ficou sem a proteção do proxy Cloudflare. Com `CONFIAR_PROXY=1` (VPS), o IP vem do último item do `X-Forwarded-For`, que o Caddy sobrescreve; sem ele, do socket, e o cabeçalho é ignorado.
- **CORS:** origens exatas de `ORIGENS_PERMITIDAS` (os hosts do Client e do Distributor) e IDs de extensão `chrome-extension://` / `moz-extension://` (MetaMask). Requisições sem `Origin` (curl) são aceitas.

O smoke test de `.github/workflows/deploy-vps.yml` confere o código `-32601`, não o texto da mensagem.

## Configuração

| Variável | Padrão | Uso |
|---|---|---|
| `URL_RPC_DESTINO` | `http://anvil:8545` | Nó JSON-RPC interno |
| `ORIGENS_PERMITIDAS` | vazio | Origens permitidas, separadas por vírgula |
| `PORTA` | `8080` | Porta de escuta |
| `LIMITE_POR_MINUTO` | `1200` | Chamadas por minuto por IP |
| `CONFIAR_PROXY` | vazio | `1` para usar o `X-Forwarded-For` do proxy da frente (só atrás do Caddy) |

## Testes

```sh
cd docker/rpc-gateway && npm test   # node --test, sem dependências
```

`servidor.test.js` cobre encaminhamento, bloqueio de métodos administrativos e de conta, lotes, erros de corpo/método e CORS.

## Limitações

Sem autenticação e sem rate limit: qualquer origem permitida, ou um cliente sem `Origin`, pode fazer leituras e enviar transações já assinadas. O contrato continua sendo a autoridade sobre o que cada conta pode fazer.
