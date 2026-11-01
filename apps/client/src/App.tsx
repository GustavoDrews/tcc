import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { criarClientePublicoRegistro } from "./blockchain/conexoes";
import { resolverConfigBlockchain, type ConfigBlockchain } from "./blockchain/config";
import { mesmoEndereco } from "./blockchain/cliente";
import {
  garantirRegistroImplantado,
  encontrarTxPagamentoCobranca,
  carregarContextoCliente,
  carregarRegistrosLeitura,
  enviarPagamentoCobranca,
  enviarAceiteTrocaCliente,
  type ContextoCliente
} from "./blockchain/registro";
import {
  aplicarContasAlteradas,
  conectarCarteiraEscolhendoConta,
  detectarCarteiraAutorizada,
  type CarteiraConectada
} from "./blockchain/carteira";
import { ErroTransacaoRevertida, mensagemErroContrato } from "./blockchain/erros";
import { montarExtrato } from "./bills/extrato";
import { ExtratoCobranca } from "./components/ExtratoCobranca";
import { Cobrancas } from "./pages/Cobrancas";
import { Consumo } from "./pages/Consumo";
import { Inicio } from "./pages/Inicio";
import { MeusMedidores } from "./pages/MeusMedidores";
import { Registros } from "./pages/Registros";
import { quantidadeTransferenciasPendentes } from "./transfer/transferencia";
import type { Cobranca } from "@tcc/types/src/index";
import type { Address, Hash } from "viem";
import { Blocks, ChartColumn, Gauge, House, ReceiptText, RefreshCw, Wallet } from "lucide-react";
import { Botao, EstadoVazio, MarcaLumen, Esqueleto, AlternarTema, Aviso, EstadoTransacao, formatarEndereco, isTransacaoEmAndamento, agoraSegundos, plural, useMolduraPagina, useRotaCaminho, type SituacaoTransacao } from "@tcc/ui";

type Pagina = "inicio" | "consumo" | "cobrancas" | "medidor" | "registros";

const CHAIN_ID = 31337;
const caminhos: Record<Pagina, string> = { inicio: "/", consumo: "/consumo", cobrancas: "/cobrancas", medidor: "/medidor", registros: "/registros" };
const navegacao = [
  { id: "inicio", rotulo: "Início", icone: House },
  { id: "consumo", rotulo: "Consumo", icone: ChartColumn },
  { id: "cobrancas", rotulo: "Cobranças", icone: ReceiptText },
  { id: "medidor", rotulo: "Medidor", icone: Gauge },
  { id: "registros", rotulo: "Registros", icone: Blocks }
] as const satisfies ReadonlyArray<{ id: Pagina; rotulo: string; icone: unknown }>;

type RotulosTx = Partial<Record<"aguardando-carteira" | "preparando" | "enviada" | "confirmando" | "confirmada", string>>;

const titulosPagina: Record<Pagina, string> = { inicio: "Início", consumo: "Consumo", cobrancas: "Cobranças", medidor: "Medidor", registros: "Registros" };

const rotulosPagamento: RotulosTx = { "aguardando-carteira": "Confirme o pagamento na sua carteira…", confirmada: "Pagamento confirmado." };

const rotulosTransferencia: RotulosTx & { falha: string } = {
  "aguardando-carteira": "Confirme a transferência na sua carteira…",
  confirmando: "Registrando a transferência…",
  confirmada: "Transferência aceita. O medidor passou para a nova carteira.",
  falha: "Não foi possível registrar a transferência."
};

// A carteira recusar a operação é um caminho normal, não uma falha: o texto do viem/MetaMask vem em inglês.
function isRecusaCarteira(erro: unknown): boolean {
  const codigo = erro && typeof erro === "object" && "code" in erro ? erro.code : undefined;
  const texto = erro instanceof Error ? erro.message : "";
  return codigo === 4001 || /user rejected|user denied/i.test(texto);
}

function mensagemDoErro(erro: unknown): string {
  const contrato = mensagemErroContrato(erro);
  if (contrato) return contrato;
  if (isRecusaCarteira(erro)) return "Você cancelou a operação na carteira.";
  if (erro && typeof erro === "object" && "shortMessage" in erro && typeof erro.shortMessage === "string") {
    return erro.shortMessage;
  }
  return erro instanceof Error ? erro.message : String(erro);
}

export default function App() {
  const { pagina, navegar, link } = useRotaCaminho(caminhos);
  const [cobrancaExtrato, setCobrancaExtrato] = useState<Cobranca | null>(null);
  const [txPagamento, setTxPagamento] = useState<{ idCobranca: bigint; hash: Hash | null } | null>(null);
  const [config, setConfig] = useState<ConfigBlockchain | null>(null);
  const [erroConfig, setErroConfig] = useState("");
  const [clientePublico, setClientePublico] = useState<ReturnType<typeof criarClientePublicoRegistro> | null>(null);
  const [carteira, setCarteira] = useState<CarteiraConectada | null>(null);
  const [erroCarteira, setErroCarteira] = useState("");
  const [contexto, setContexto] = useState<ContextoCliente | null>(null);
  const [erroCarga, setErroCarga] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [transacao, setTransacao] = useState<SituacaoTransacao>({ fase: "ocioso" });
  const [rotulosTransacao, setRotulosTransacao] = useState<RotulosTx>(rotulosPagamento);
  useMolduraPagina(pagina, `${pagina ? titulosPagina[pagina] : "Página não encontrada"} · Lumen Cliente`);

  const carteiraRef = useRef<CarteiraConectada | null>(null);
  const sequenciaCarga = useRef(0);
  carteiraRef.current = carteira;

  useEffect(() => {
    try {
      const resolvido = resolverConfigBlockchain(
        import.meta.env.VITE_URL_RPC_ANVIL,
        import.meta.env.VITE_ENDERECO_REGISTRO_ENERGIA
      );
      setConfig(resolvido);
      setClientePublico(criarClientePublicoRegistro(resolvido));
    } catch (erro) {
      setErroConfig(mensagemDoErro(erro));
    }
  }, []);

  useEffect(() => {
    const provedor = window.ethereum;
    if (!provedor) return;

    const handleChainAlterada = (chainId: string) => {
      setCarteira((atual) => atual ? { ...atual, chainId: Number(chainId) } : atual);
    };
    const handleContasAlteradas = (contas: string[]) => {
      try {
        setErroCarteira("");
        setTransacao({ fase: "ocioso" });
        setCarteira((atual) => aplicarContasAlteradas(atual, contas));
      } catch (erro) {
        setErroCarteira(mensagemDoErro(erro));
      }
    };

    void detectarCarteiraAutorizada(provedor)
      .then((detectado) => setCarteira((atual) => atual ?? detectado))
      .catch(() => undefined);

    provedor.on("chainChanged", handleChainAlterada);
    provedor.on("accountsChanged", handleContasAlteradas);
    return () => {
      provedor.removeListener("chainChanged", handleChainAlterada);
      provedor.removeListener("accountsChanged", handleContasAlteradas);
    };
  }, []);

  const conta = carteira?.endereco;
  const onRedeLocal = carteira?.chainId === CHAIN_ID;

  const carregarContexto = useCallback(async () => {
    if (!config || !clientePublico || !conta || !onRedeLocal) return;
    const sequencia = ++sequenciaCarga.current;
    setCarregando(true);
    setErroCarga("");
    try {
      await garantirRegistroImplantado(clientePublico, config);
      const carregado = await carregarContextoCliente(clientePublico, config, conta);
      if (sequencia === sequenciaCarga.current) setContexto(carregado);
    } catch (erro) {
      if (sequencia === sequenciaCarga.current) setErroCarga(mensagemDoErro(erro));
    } finally {
      if (sequencia === sequenciaCarga.current) setCarregando(false);
    }
  }, [config, clientePublico, conta, onRedeLocal]);

  useEffect(() => {
    setErroCarga("");
    if (!conta || !onRedeLocal) setCarregando(false);
    void carregarContexto();
    return () => {
      sequenciaCarga.current += 1;
    };
  }, [carregarContexto, conta, onRedeLocal]);

  // Nunca exibir dados carregados para uma conta anterior.
  const contextoVisivel = useMemo(
    () => contexto && conta && mesmoEndereco(contexto.conta, conta) ? contexto : null,
    [contexto, conta]
  );

  async function conectarCarteira() {
    const provedor = window.ethereum;
    if (!provedor) {
      setErroCarteira("Nenhuma carteira encontrada neste navegador. Instale uma extensão de carteira, como a MetaMask, e tente de novo.");
      return;
    }
    try {
      setErroCarteira("");
      setCarteira(await conectarCarteiraEscolhendoConta(provedor));
      setTransacao({ fase: "ocioso" });
    } catch (erro) {
      setErroCarteira(mensagemDoErro(erro));
    }
  }

  async function pagarCobranca(cobranca: Cobranca) {
    const pagador = carteiraRef.current;
    const provedor = window.ethereum;
    if (pagando) return;
    if (!config || !clientePublico || !pagador || !provedor) {
      setTransacao({ fase: "erro", mensagem: "Não foi possível pagar. Conecte sua carteira e tente de novo." });
      return;
    }
    if (pagador.chainId !== CHAIN_ID) {
      setTransacao({ fase: "erro", mensagem: "Troque a carteira para a rede do sistema para pagar." });
      return;
    }

    // Só atualiza o feedback se a conta que iniciou o pagamento ainda for a conta ativa.
    const aindaPagador = () => mesmoEndereco(carteiraRef.current?.endereco, pagador.endereco);
    setRotulosTransacao(rotulosPagamento);
    setTransacao({ fase: "preparando" });
    let hashEnviado: Hash | undefined;
    try {
      const resultado = await enviarPagamentoCobranca(
        clientePublico,
        config,
        pagador.endereco,
        provedor,
        cobranca.id,
        (hash) => {
          hashEnviado = hash;
          if (aindaPagador()) setTransacao({ fase: "enviada", hash });
        },
        () => {
          if (hashEnviado && aindaPagador()) setTransacao({ fase: "confirmando", hash: hashEnviado });
        },
        () => {
          if (aindaPagador()) setTransacao({ fase: "aguardando-carteira" });
        }
      );
      if (aindaPagador()) setTransacao({ fase: "confirmada", hash: resultado.hash });
    } catch (erro) {
      if (aindaPagador()) {
        setTransacao(erro instanceof ErroTransacaoRevertida
          ? { fase: "recusada", hash: erro.hash, mensagem: "O registro não aceitou o pagamento. O valor não foi transferido." }
          : {
              fase: "erro",
              mensagem: `Não foi possível pagar. ${mensagemDoErro(erro)}`,
              ...(hashEnviado ? { hash: hashEnviado } : {})
            });
      }
    } finally {
      void carregarContexto();
    }
  }

  async function aceitarTransferencia(idMedidor: bigint, novoCliente: Address) {
    const owner = carteiraRef.current;
    const provedor = window.ethereum;
    if (isTransacaoEmAndamento(transacao)) return;
    if (!config || !clientePublico || !owner || !provedor || owner.chainId !== CHAIN_ID) {
      setTransacao({ fase: "erro", mensagem: "Troque a carteira para a rede do sistema para continuar." });
      return;
    }
    const aindaOwner = () => mesmoEndereco(carteiraRef.current?.endereco, owner.endereco);
    const { falha, ...rotulos } = rotulosTransferencia;
    setRotulosTransacao(rotulos);
    setTransacao({ fase: "preparando" });
    let hashEnviado: Hash | undefined;
    try {
      const hash = await enviarAceiteTrocaCliente(clientePublico, config, owner.endereco, provedor, idMedidor, novoCliente, (fase) => {
        if (fase.fase !== "aguardando-carteira") hashEnviado = fase.hash;
        if (aindaOwner()) setTransacao(fase);
      });
      if (aindaOwner()) setTransacao({ fase: "confirmada", hash });
    } catch (erro) {
      if (aindaOwner()) {
        setTransacao(erro instanceof ErroTransacaoRevertida
          ? { fase: "recusada", hash: erro.hash, mensagem: falha }
          : { fase: "erro", mensagem: `${falha} ${mensagemDoErro(erro)}`, ...(hashEnviado ? { hash: hashEnviado } : {}) });
      }
    } finally {
      void carregarContexto();
    }
  }

  // Sem cliente RPC lança erro: uma lista vazia seria lida como "registros não localizados".
  const carregarRegistros = useCallback(async (idMedidor: bigint) => {
    if (!clientePublico || !config) throw new Error("Serviço da rede ainda não configurado.");
    return carregarRegistrosLeitura(clientePublico, config, idMedidor);
  }, [clientePublico, config]);

  useEffect(() => {
    if (!cobrancaExtrato?.paga || !clientePublico || !config) return;
    let ativo = true;
    const idCobranca = cobrancaExtrato.id;
    encontrarTxPagamentoCobranca(clientePublico, config, idCobranca)
      .catch(() => null)
      .then((hash) => { if (ativo) setTxPagamento({ idCobranca, hash }); });
    return () => { ativo = false; };
  }, [cobrancaExtrato, clientePublico, config]);

  const pagando = isTransacaoEmAndamento(transacao);
  const pendente = contextoVisivel ? quantidadeTransferenciasPendentes(contextoVisivel.medidores) : 0;
  const extrato = cobrancaExtrato && contextoVisivel && config
    ? montarExtrato(cobrancaExtrato, contextoVisivel.medidores, { enderecoRegistro: config.enderecoRegistro, chainId: CHAIN_ID }, agoraSegundos())
    : null;

  return (
    <div className="moldura">
      <header className="topoapp">
        <div className="topoapp-interno">
          <div className="marca">
            <MarcaLumen size={30} variante="cliente" />
            <div><strong>Lumen</strong><span>Cliente</span></div>
          </div>
          {carteira && <nav aria-label="Navegação principal" className="navtopo">
            {navegacao.map(({ id, rotulo, icone: Icone }) => (
              <a {...link(id)} aria-current={pagina === id ? "page" : undefined} className="navtopo-item" key={id}>
                <Icone aria-hidden size={18} strokeWidth={1.75} />
                <span>{rotulo}</span>
                {id === "medidor" && pendente > 0 && <span aria-label={plural(pendente, "pendente", "pendentes")} className="nav-contagem">{pendente}</span>}
              </a>
            ))}
          </nav>}
          <div className="carteira-area">
            <AlternarTema />
            {carteira ? (
              <>
                <Botao
                  aria-label="Atualizar dados"
                  disabled={carregando || !onRedeLocal}
                  icone={<RefreshCw aria-hidden className={carregando ? "ui-girar" : undefined} size={15} />}
                  onClick={() => void carregarContexto()}
                  size="sm"
                  variante="fantasma"
                />
                <button className="carteira-chip" onClick={() => void conectarCarteira()} title={`${carteira.endereco} · toque para trocar de conta`} type="button">
                  <span className={`rede-ponto ${onRedeLocal ? "rede-ok" : "rede-ruim"}`} aria-hidden />
                  <code>{formatarEndereco(carteira.endereco)}</code>
                </button>
              </>
            ) : null}
          </div>
        </div>
      </header>

      <main className="conteudo">
        <div className="avisos">
          {erroConfig && (
            <Aviso title="Portal indisponível" tom="perigo">
              O portal não está configurado corretamente. Avise a distribuidora.
              <details><summary>Detalhes técnicos</summary>{erroConfig}</details>
            </Aviso>
          )}
          {erroCarteira && <Aviso tom="perigo">{erroCarteira}</Aviso>}
          {carteira && !onRedeLocal && (
            <Aviso title="Rede incorreta" tom="alerta">Sua carteira está em outra rede. Troque para a rede do sistema (#{CHAIN_ID}) no seletor de redes da carteira.</Aviso>
          )}
          {erroCarga && (
            <Aviso acao={<Botao onClick={() => void carregarContexto()} size="sm">Tentar novamente</Botao>} title="Não foi possível carregar seus dados" tom="perigo">
              {erroCarga}
            </Aviso>
          )}
          {contextoVisivel && pendente > 0 && pagina !== "medidor" && (
            <Aviso
              acao={<Botao onClick={() => navegar("medidor")} size="sm">Ver medidor</Botao>}
              title={pendente === 1 ? "1 transferência de medidor aguarda a sua resposta" : `${pendente} transferências de medidor aguardam a sua resposta`}
              tom="info"
            >
              A distribuidora propôs passar um medidor para outra carteira. Sem a sua aceitação, a mudança só vale depois do prazo do aviso público.
            </Aviso>
          )}
        </div>
        <div className="ui-tx-doca">
          <EstadoTransacao
            rotulos={rotulosTransacao}
            onDispensar={() => setTransacao({ fase: "ocioso" })}
            estado={transacao}
          />
        </div>

        {!carteira && (
          <div className="boasvindas ui-lancamento">
            <section aria-label="Lumen" className="ui-lancamento-marca">
              <div className="ui-lancamento-simbolo">
                <MarcaLumen size={40} variante="distribuidora" />
                <div><strong>Lumen</strong><span>Portal do Cliente</span></div>
              </div>
              <p className="ui-lancamento-frase">Sua energia, medida e registrada.</p>
              <p className="ui-lancamento-nota">Cada leitura é assinada pelo medidor e registrada para você conferir.</p>
            </section>
            <section className="ui-lancamento-principal">
              <h1>Conecte a carteira associada ao seu medidor</h1>
              <p>Acompanhe seu consumo, veja suas cobranças e pague pelo portal. A carteira (por exemplo, a MetaMask) é o aplicativo que identifica você no sistema.</p>
              <Botao icone={<Wallet aria-hidden size={16} />} onClick={() => void conectarCarteira()} variante="primario">Conectar carteira</Botao>
            </section>
          </div>
        )}
        {carteira && onRedeLocal && !contextoVisivel && !erroCarga && (
          <div className="carregando-linha"><Esqueleto rotulo="Carregando seus dados…" linhasTexto={5} /></div>
        )}
        {carteira && onRedeLocal && contextoVisivel && (
          <>
            {pagina === "inicio" && (
              <Inicio
                chainId={CHAIN_ID}
                contexto={contextoVisivel}
                onNavegar={navegar}
                onPagar={(cobranca) => void pagarCobranca(cobranca)}
                onExtrato={setCobrancaExtrato}
                pagando={pagando}
                carteira={carteira}
              />
            )}
            {pagina === null && (
              <EstadoVazio acao={<a className="ui-link-botao" {...link("inicio")}>Ir para o início</a>} title="Página não encontrada">
                O endereço acessado não corresponde a nenhuma tela do portal.
              </EstadoVazio>
            )}
            {pagina === "consumo" && <Consumo medidores={contextoVisivel.medidores} />}
            {pagina === "cobrancas" && (
              <Cobrancas
                cobrancas={contextoVisivel.cobrancas}
                chainId={CHAIN_ID}
                medidores={contextoVisivel.medidores}
                onPagar={(cobranca) => void pagarCobranca(cobranca)}
                onExtrato={setCobrancaExtrato}
                pagando={pagando}
                carteira={carteira}
              />
            )}
            {pagina === "medidor" && (
              <MeusMedidores ocupado={pagando} medidores={contextoVisivel.medidores} agora={contextoVisivel.timestampChain} onAceitarTransferencia={(idMedidor, novoCliente) => void aceitarTransferencia(idMedidor, novoCliente)} />
            )}
            {pagina === "registros" && <Registros carregarRegistros={carregarRegistros} medidores={contextoVisivel.medidores} />}
          </>
        )}
      </main>
      <ExtratoCobranca
        onFechar={() => setCobrancaExtrato(null)}
        txPagamento={txPagamento?.idCobranca === cobrancaExtrato?.id ? txPagamento?.hash : null}
        extrato={extrato}
      />
      {config && <footer className="rodapeapp">Ambiente de demonstração · Registro <code title={config.enderecoRegistro}>{formatarEndereco(config.enderecoRegistro)}</code> (rede #{CHAIN_ID})</footer>}
    </div>
  );
}
