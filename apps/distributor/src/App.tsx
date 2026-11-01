import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getAddress, isAddress, type Address, type Hash } from "viem";
import { ChartColumn, Fingerprint, Gauge, History, LayoutDashboard, LogOut, Menu, ReceiptText, RefreshCw, ScrollText, Users as UsersIcon, Wallet, X } from "lucide-react";
import { Botao, EstadoVazio, MarcaLumen, Aviso, AlternarTema, EstadoTransacao, formatarEndereco, isTransacaoEmAndamento, useMolduraPagina, useRotaCaminho, type SituacaoTransacao } from "@tcc/ui";
import { PERMISSOES, rotulosPerfil, type Permissao } from "./auth/permissoes";
import { GuardaSessao } from "./auth/GuardaSessao";
import { ProvedorSessao, useSessao } from "./auth/sessao";
import { criarClientePublicoRegistro } from "./blockchain/conexoes";
import { resolverConfigBlockchain } from "./blockchain/config";
import { classificarFalha } from "./blockchain/erros";
import {
  encontrarRecibo,
  carregarRetratoRegistro,
  lerEstadoMedidor,
  verificarAcessoAdministrador,
  type RetratoRegistro,
  type EscritaRegistro,
  type FaseEscrita,
  type ResultadoEscrita
} from "./blockchain/registro";
import { registrarTransacaoGovernanca, assinarComoOwner } from "./operations/governanca";
import { isEscritaGovernanca, escritaRelay } from "./operations/relay";
import { Auditoria } from "./pages/Auditoria";
import { Cobrancas } from "./pages/Cobrancas";
import { Consumo } from "./pages/Consumo";
import { Painel } from "./pages/Painel";
import { Dispositivos } from "./pages/Dispositivos";
import { Medidores } from "./pages/Medidores";
import { Operacoes } from "./pages/Operacoes";
import { Usuarios } from "./pages/Usuarios";
import { Carteiras } from "./pages/Carteiras";

type Pagina = "painel" | "medidores" | "cobrancas" | "consumo" | "dispositivos" | "operacoes" | "carteiras" | "usuarios" | "auditoria";

// Textos opcionais de uma escrita, por fase; sem eles o EstadoTransacao usa os padrões.
type RotulosTx = Partial<Record<Exclude<SituacaoTransacao["fase"], "ocioso" | "erro" | "recusada">, string>>;

const CHAIN_ID = 31337;
const caminhos: Record<Pagina, string> = {
  painel: "/",
  medidores: "/medidores",
  cobrancas: "/cobrancas",
  consumo: "/consumo",
  dispositivos: "/dispositivos",
  operacoes: "/operacoes",
  carteiras: "/carteiras",
  usuarios: "/usuarios",
  auditoria: "/auditoria"
};

// Quem enxerga cada tela. A lista de permissões vem do servidor; isto só organiza a interface (a API autoriza).
const acessoPagina: Record<Pagina, readonly Permissao[]> = {
  painel: [PERMISSOES.relatoriosLer],
  medidores: [PERMISSOES.medidoresLer],
  cobrancas: [PERMISSOES.cobrancasLer],
  consumo: [PERMISSOES.relatoriosLer],
  dispositivos: [PERMISSOES.relatoriosLer],
  operacoes: [PERMISSOES.operacoesLerTodas, PERMISSOES.operacoesLerProprias],
  carteiras: [PERMISSOES.carteirasGerenciar],
  usuarios: [PERMISSOES.usuariosGerenciar],
  auditoria: [PERMISSOES.auditoriaLer]
};

const navegacao = [
  { id: "painel", rotulo: "Visão geral", icone: LayoutDashboard },
  { id: "medidores", rotulo: "Medidores", icone: Gauge },
  { id: "cobrancas", rotulo: "Cobranças", icone: ReceiptText },
  { id: "consumo", rotulo: "Consumo", icone: ChartColumn },
  { id: "dispositivos", rotulo: "Dispositivos", icone: Fingerprint },
  { id: "operacoes", rotulo: "Operações", icone: History },
  { id: "carteiras", rotulo: "Carteiras", icone: Wallet },
  { id: "usuarios", rotulo: "Usuários", icone: UsersIcon },
  { id: "auditoria", rotulo: "Auditoria", icone: ScrollText }
] as const satisfies ReadonlyArray<{ id: Pagina; rotulo: string; icone: unknown }>;

const titulosPagina: Record<Pagina, string> = {
  painel: "Visão geral",
  medidores: "Medidores",
  cobrancas: "Cobranças",
  consumo: "Consumo",
  dispositivos: "Dispositivos",
  operacoes: "Operações",
  carteiras: "Carteiras",
  usuarios: "Usuários",
  auditoria: "Auditoria"
};

export interface AcoesAdministrador {
  // Envia uma escrita administrativa já validada; lança erro (classificável) em qualquer falha.
  enviar: (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void) => Promise<ResultadoEscrita>;
  encontrarRecibo: (hash: Hash) => Promise<ResultadoEscrita["recibo"] | null>;
  lerEstadoMedidor: (idMedidor: bigint) => Promise<{ cliente: Address | null }>;
  atualizar: () => Promise<RetratoRegistro | null>;
  setOperacaoRodando: (rodando: boolean) => void;
}

export default function App() {
  return (
    <ProvedorSessao>
      <GuardaSessao>
        <Portal />
      </GuardaSessao>
    </ProvedorSessao>
  );
}

function Portal() {
  const { estado, api, pode, podeAlgum, sair } = useSessao();
  const { pagina, navegar, link } = useRotaCaminho(caminhos);
  const [menuAberto, setMenuAberto] = useState(false);
  // Os dados do contrato são públicos: o portal os lê direto do RPC, sem carteira e sem passar pela API.
  const preparar = useMemo(() => {
    try {
      const config = resolverConfigBlockchain(
        import.meta.env.VITE_URL_RPC_ANVIL,
        import.meta.env.VITE_ENDERECO_REGISTRO_ENERGIA
      );
      return { config, clientePublico: criarClientePublicoRegistro(config), error: "" };
    } catch (erro) {
      return { config: null, clientePublico: null, error: classificarFalha(erro).mensagem };
    }
  }, []);
  const { config, clientePublico } = preparar;
  const [retrato, setRetrato] = useState<RetratoRegistro | null>(null);
  const [erroCarga, setErroCarga] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [transacao, setTransacao] = useState<SituacaoTransacao>({ fase: "ocioso" });
  const [rotulosTransacao, setRotulosTransacao] = useState<RotulosTx | undefined>(undefined);
  const [operacaoRodando, setOperacaoRodando] = useState(false);
  // Transações do owner já minerada(s) cujo registro no portal falhou: o hash fica aqui até ser registrado.
  const [naoRegistrado, setNaoRegistrado] = useState<Hash[]>([]);
  const [erroRegistro, setErroRegistro] = useState("");

  const sequenciaCarga = useRef(0);
  const verificado = useRef(false);
  // Chaves de idempotência das escritas pela API: repetir o mesmo pedido após uma falha de rede não envia outra transação.
  const chavesIdempotencia = useRef(new Map<string, string>());
  const operacao = useRef(0);

  // Uma resposta antiga nunca sobrescreve uma carga mais nova; o portal desmontado (sessão encerrada) ignora o resto.
  const atualizar = useCallback(async (): Promise<RetratoRegistro | null> => {
    if (!config || !clientePublico) return null;
    const sequencia = ++sequenciaCarga.current;
    setCarregando(true);
    setErroCarga("");
    try {
      if (!verificado.current) {
        await verificarAcessoAdministrador(clientePublico, config);
        verificado.current = true;
      }
      const dados = await carregarRetratoRegistro(clientePublico, config);
      if (sequencia !== sequenciaCarga.current) return null;
      setRetrato(dados);
      return dados;
    } catch (erro) {
      if (sequencia === sequenciaCarga.current) setErroCarga(classificarFalha(erro).mensagem);
      return null;
    } finally {
      if (sequencia === sequenciaCarga.current) setCarregando(false);
    }
  }, [config, clientePublico]);

  useEffect(() => {
    void atualizar();
  }, [atualizar]);

  // Gaveta do menu (telas estreitas): Esc fecha.
  useEffect(() => {
    if (!menuAberto) return;
    const onKeyDown = (evento: KeyboardEvent) => { if (evento.key === "Escape") setMenuAberto(false); };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menuAberto]);

  // Bloqueia qualquer nova escrita enquanto uma transação (simples, wizard ou lote) está em andamento.
  const ocupado = isTransacaoEmAndamento(transacao) || operacaoRodando;

  const enviar = useCallback(async (acao: EscritaRegistro, onFase: (fase: FaseEscrita) => void): Promise<ResultadoEscrita> => {
    if (!config || !clientePublico) throw new Error("Dados do sistema não carregados. Atualize e tente novamente.");
    // Tarifa e lista de operadores só valem assinadas pelo owner, na carteira dele; o resto é executado pela API.
    if (isEscritaGovernanca(acao)) {
      return assinarComoOwner(
        { api, clientePublico, config, onNaoRegistrado: (hash) => setNaoRegistrado((lista) => (lista.includes(hash) ? lista : [...lista, hash])) },
        acao,
        onFase
      );
    }
    return escritaRelay({ api, clientePublico, chaves: chavesIdempotencia.current }, acao, onFase);
  }, [api, config, clientePublico]);

  const acoes: AcoesAdministrador = useMemo(() => ({
    enviar,
    atualizar,
    setOperacaoRodando,
    encontrarRecibo: async (hash) => clientePublico ? encontrarRecibo(clientePublico, hash) : null,
    lerEstadoMedidor: async (idMedidor) => {
      if (!clientePublico || !config) throw new Error("Dados do sistema não carregados.");
      return lerEstadoMedidor(clientePublico, config, idMedidor);
    }
  }), [enviar, atualizar, clientePublico, config]);

  // `true` quando a transação foi confirmada (as páginas que dependem do resultado recarregam a própria lista).
  async function executarEscritaAdministrador(acao: EscritaRegistro, rotulos?: RotulosTx): Promise<boolean> {
    if (ocupado) return false;
    const proprio = ++operacao.current;
    let hashMandado: Hash | undefined;
    const aplicar = (proximo: SituacaoTransacao) => setTransacao((atual) =>
      proprio === operacao.current || (hashMandado !== undefined && "hash" in atual && atual.hash === hashMandado) ? proximo : atual);
    setRotulosTransacao(rotulos);
    try {
      const { hash } = await enviar(acao, (fase) => {
        if (fase.fase === "enviada" || fase.fase === "confirmando") hashMandado = fase.hash;
        aplicar(fase);
      });
      aplicar({ fase: "confirmada", hash });
      void atualizar();
      return true;
    } catch (erro) {
      const falha = classificarFalha(erro);
      aplicar(falha.tipo === "recusada" && falha.hash
        ? { fase: "recusada", hash: falha.hash, mensagem: falha.mensagem }
        : { fase: "erro", mensagem: falha.mensagem, ...(falha.hash ? { hash: falha.hash } : {}) });
      return false;
    }
  }

  function associarCliente(idMedidor: bigint, textoCliente: string) {
    if (!isAddress(textoCliente.trim())) {
      setTransacao({ fase: "erro", mensagem: "Informe uma carteira válida para o cliente: começa com 0x e tem 42 caracteres." });
      return;
    }
    const cliente = getAddress(textoCliente.trim());
    const atual = retrato?.medidores.find((visao) => visao.medidor.id === idMedidor)?.cliente ?? null;
    // Medidor com cliente: a troca passa pelo aviso público do contrato (setClienteMedidor reverteria).
    const functionName = atual && atual !== cliente ? "proporClienteMedidor" : "setClienteMedidor";
    void executarEscritaAdministrador({ functionName, args: [idMedidor, cliente] });
  }

  async function registroPendente(hash: Hash) {
    setErroRegistro("");
    try {
      await registrarTransacaoGovernanca(api, hash);
      setNaoRegistrado((lista) => lista.filter((item) => item !== hash));
    } catch (erro) {
      setErroRegistro(classificarFalha(erro).mensagem);
    }
  }

  const permitido = (id: Pagina) => podeAlgum(...acessoPagina[id]);
  const navegacaoVisivel = navegacao.filter(({ id }) => permitido(id));
  // Perfil sem acesso à visão geral (funcionário) abre na primeira tela que pode usar.
  const inicio = navegacaoVisivel[0]?.id ?? null;
  const mostrado: Pagina | null = pagina === "painel" && !permitido("painel") ? inicio : pagina;
  useMolduraPagina(mostrado, `${mostrado ? titulosPagina[mostrado] : "Página não encontrada"} · Lumen Distribuidora`);

  const medidores = retrato?.medidores ?? [];
  const cobrancas = retrato?.cobrancas ?? [];
  const escritasDesativadas = carregando || ocupado || !retrato;
  const carregandoInicial = carregando && !retrato;
  const usuario = estado.status === "autenticado" ? estado.usuario : null;

  return (
    <div className="moldura">
      {menuAberto && <div aria-hidden className="barralateral-veu" onClick={() => setMenuAberto(false)} />}
      <aside className="barralateral">
        <div className="barralateral-cabeca">
          <div className="marca">
            <MarcaLumen size={30} variante="distribuidora" />
            <div><strong>Lumen</strong><span>Distribuidora</span></div>
          </div>
          <AlternarTema className="barralateral-tema" />
          <button
            aria-controls="main-navigation"
            aria-expanded={menuAberto}
            className="menu-alternar"
            onClick={() => setMenuAberto((aberto) => !aberto)}
            type="button"
          >
            {menuAberto ? <X aria-hidden size={18} /> : <Menu aria-hidden size={18} />}
            <span>Menu</span>
          </button>
        </div>
        <div className={`barralateral-corpo${menuAberto ? " barralateral-aberto" : ""}`}>
          <nav aria-label="Navegação principal" id="main-navigation" onClick={() => setMenuAberto(false)}>
            {navegacaoVisivel.map(({ id, rotulo, icone: Icone }) => (
              <a {...link(id)} aria-current={mostrado === id ? "page" : undefined} className="nav-item" key={id}>
                <Icone aria-hidden size={18} strokeWidth={1.75} />
                <span>{rotulo}</span>
              </a>
            ))}
          </nav>
          <div className="barralateral-pe">
            <div className="conta">
              <span className="conta-rotulo">{usuario ? rotulosPerfil[usuario.perfil] : ""}</span>
              {usuario && <code title={usuario.nomeExibicao}>{usuario.usuario}</code>}
              {usuario?.perfil === "administrador" && (
                <details className="conta-meta">
                  <summary>Detalhes técnicos</summary>
                  Rede #{CHAIN_ID}{config ? <> · registro <code title={config.enderecoRegistro}>{formatarEndereco(config.enderecoRegistro)}</code></> : null}
                </details>
              )}
            </div>
            <div className="conta-acoes">
              <Botao
                disabled={carregando || !config}
                icone={<RefreshCw aria-hidden className={carregando ? "ui-girar" : undefined} size={15} />}
                onClick={() => { setMenuAberto(false); void atualizar(); }}
                size="sm"
                variante="fantasma"
              >
                {carregando ? "Atualizando…" : "Atualizar dados"}
              </Botao>
              <Botao icone={<LogOut aria-hidden size={15} />} onClick={() => { setMenuAberto(false); void sair(); }} size="sm" variante="fantasma">Sair</Botao>
            </div>
          </div>
        </div>
      </aside>

      <main className="conteudo">
        <div className="avisos">
          {preparar.error && (
            <Aviso title="Configuração incompleta" tom="perigo">
              O portal não conseguiu se conectar ao registro. Avise o administrador do sistema.
              <details><summary>Detalhes técnicos</summary>{preparar.error}</details>
            </Aviso>
          )}
          {erroCarga && (
            <Aviso
              acao={<Botao onClick={() => void atualizar()} size="sm">Tentar novamente</Botao>}
              title="Não foi possível carregar os dados"
              tom="perigo"
            >
              {erroCarga}
            </Aviso>
          )}
          {naoRegistrado.map((hash) => (
            <Aviso
              acao={<Botao onClick={() => void registroPendente(hash)} size="sm">Registrar agora</Botao>}
              key={hash}
              title="Transação confirmada, mas ainda não registrada no portal"
              tom="alerta"
            >
              A transação <code title={hash}>{formatarEndereco(hash)}</code> foi assinada pelo titular do registro e aceita pela rede, mas o
              portal não conseguiu guardá-la na auditoria. A mudança já está valendo no registro.
            </Aviso>
          ))}
          {erroRegistro && <Aviso tom="perigo">{erroRegistro}</Aviso>}
        </div>
        <div className="ui-tx-doca">
          <EstadoTransacao
            rotulos={rotulosTransacao}
            onDispensar={() => setTransacao({ fase: "ocioso" })}
            estado={transacao}
          />
        </div>

        {mostrado === null && pagina === null && (
          <EstadoVazio acao={inicio ? <a className="ui-link-botao" {...link(inicio)}>Ir para o início</a> : undefined} title="Página não encontrada">
            O endereço acessado não corresponde a nenhuma tela do portal.
          </EstadoVazio>
        )}
        {mostrado === null && pagina !== null && (
          <EstadoVazio title="Sem acesso">Seu perfil não inclui nenhuma tela do portal. Peça a um administrador para revisar o seu acesso.</EstadoVazio>
        )}
        {mostrado !== null && !permitido(mostrado) && (
          <EstadoVazio acao={inicio ? <a className="ui-link-botao" {...link(inicio)}>Ir para o início</a> : undefined} title="Sem permissão para esta tela">
            O seu perfil não inclui acesso a esta página. Peça a um administrador se precisar dela.
          </EstadoVazio>
        )}
        {mostrado === "painel" && permitido("painel") && <Painel cobrancas={cobrancas} carregando={carregandoInicial} medidores={medidores} retrato={retrato} onNavegar={navegar} />}
        {mostrado === "medidores" && permitido("medidores") && (
          <Medidores
            acoes={acoes}
            pode={pode}
            disabled={escritasDesativadas}
            carregando={carregandoInicial}
            medidores={medidores}
            onAssociar={associarCliente}
            onTrocaCliente={(idMedidor, acao) => void executarEscritaAdministrador({ functionName: acao === "aplicar" ? "aplicarTrocaCliente" : "cancelarTrocaCliente", args: [idMedidor] })}
            onDefinirVersaoFirmware={(idMedidor, versao) => void executarEscritaAdministrador({ functionName: "setVersaoFirmware", args: [idMedidor, versao] })}
            onDefinirAtivo={(idMedidor, ativo) => void executarEscritaAdministrador({ functionName: ativo ? "ativarMedidor" : "desativarMedidor", args: [idMedidor] })}
            onRegularizarViolacao={(idMedidor, motivo) => void executarEscritaAdministrador({ functionName: "regularizarViolacao", args: [idMedidor, motivo] })}
            retrato={retrato}
          />
        )}
        {mostrado === "cobrancas" && permitido("cobrancas") && (
          <Cobrancas
            acoes={acoes}
            cobrancas={cobrancas}
            pode={pode}
            disabled={escritasDesativadas}
            medidores={medidores}
            onCriarCobranca={(idMedidor, comeco, fim, vence) => void executarEscritaAdministrador({ functionName: "criarCobranca", args: [idMedidor, comeco, fim, vence] })}
            onCancelarCobranca={(idCobranca, motivo) => void executarEscritaAdministrador({ functionName: "cancelarCobranca", args: [idCobranca, motivo] })}
            onDefinirTarifa={(wei) => void executarEscritaAdministrador({ functionName: "setTarifa", args: [wei] })}
            retrato={retrato}
            tarifaWeiPorWh={retrato?.tarifaWeiPorWh ?? 0n}
          />
        )}
        {mostrado === "consumo" && permitido("consumo") && <Consumo medidores={medidores} />}
        {mostrado === "dispositivos" && permitido("dispositivos") && <Dispositivos medidores={medidores} />}
        {mostrado === "operacoes" && permitido("operacoes") && <Operacoes />}
        {mostrado === "carteiras" && permitido("carteiras") && (
          <Carteiras disabled={escritasDesativadas} onGovernanca={(acao) => executarEscritaAdministrador(acao)} />
        )}
        {mostrado === "usuarios" && permitido("usuarios") && <Usuarios />}
        {mostrado === "auditoria" && permitido("auditoria") && <Auditoria />}
      </main>
    </div>
  );
}
