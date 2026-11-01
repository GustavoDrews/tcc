import { useState, type FormEvent } from "react";
import { Wallet } from "lucide-react";
import { Selo, Botao, BotaoCopiar, TabelaDados, EstadoVazio, Campo, ListaChaveValor, Aviso, CabecalhoPagina, Secao, formatarEndereco, type Coluna, Esqueleto } from "@tcc/ui";
import { formatarDataHora } from "../auth/formato";
import { useSessao } from "../auth/sessao";
import { useDadosApi } from "../auth/useDadosApi";
import { classificarFalha } from "../blockchain/erros";
import type { EscritaRegistro } from "../blockchain/registro";
import { registrarTransacaoGovernanca } from "../operations/governanca";

export type EscritaOperador = Extract<EscritaRegistro, { functionName: "autorizarOperador" | "revogarOperador" }>;

interface LinhaCarteira {
  id: string;
  endereco: string;
  rotulo: string;
  criadoEm: string;
  // Lidos do contrato a cada consulta: o cadastro no portal não autoriza nada.
  autorizada: boolean;
  isRelayer: boolean;
}

interface EstadoChain {
  chainId: number;
  enderecoRegistro: string;
  owner: string;
  pausado: boolean;
  relayer: { endereco: string | null; autorizada: boolean; isOwner: boolean };
}

interface CarteirasProps {
  disabled: boolean;
  // Assina com a carteira do owner (fluxo de governança); `true` quando a transação foi confirmada.
  onGovernanca: (acao: EscritaOperador) => Promise<boolean>;
}

export function Carteiras({ disabled, onGovernanca }: CarteirasProps) {
  const { api } = useSessao();
  const carteiras = useDadosApi<LinhaCarteira[]>("/v1/carteiras");
  const status = useDadosApi<EstadoChain>("/v1/blockchain/estado");
  const [endereco, setEndereco] = useState("");
  const [rotulo, setRotulo] = useState("");
  const [hash, setHash] = useState("");
  const [erro, setErro] = useState("");
  const [mensagem, setMensagem] = useState("");
  const [salvando, setSalvando] = useState(false);
  // Autorizar uma carteira que não é o relayer dá acesso direto ao contrato: pede confirmação explícita.
  const [confirmando, setConfirmando] = useState<{ carteira: LinhaCarteira; acao: EscritaOperador["functionName"] } | null>(null);
  const linhas = carteiras.dados ?? [];
  const relayer = status.dados?.relayer;

  const recarregarTudo = () => { carteiras.recarregar(); status.recarregar(); };

  async function cadastrar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setSalvando(true);
    setErro("");
    setMensagem("");
    try {
      await api.post("/v1/carteiras", { endereco: endereco.trim(), rotulo });
      setEndereco("");
      setRotulo("");
      carteiras.recarregar();
    } catch (falha) {
      setErro(classificarFalha(falha).mensagem);
    } finally {
      setSalvando(false);
    }
  }

  async function hashRegistro(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setSalvando(true);
    setErro("");
    setMensagem("");
    try {
      await registrarTransacaoGovernanca(api, hash.trim() as `0x${string}`);
      setHash("");
      setMensagem("Transação registrada no portal.");
      recarregarTudo();
    } catch (falha) {
      setErro(classificarFalha(falha).mensagem);
    } finally {
      setSalvando(false);
    }
  }

  async function assinar(carteira: LinhaCarteira, acao: EscritaOperador["functionName"]) {
    setConfirmando(null);
    setErro("");
    setMensagem("");
    const confirmada = await onGovernanca({ functionName: acao, args: [carteira.endereco as `0x${string}`] });
    if (confirmada) recarregarTudo();
  }

  const colunas: Array<Coluna<LinhaCarteira>> = [
    { chave: "rotulo", cabecalho: "Rótulo", renderizar: (carteira) => <strong>{carteira.rotulo}</strong>, valorOrdenacao: (carteira) => carteira.rotulo },
    { chave: "endereco", cabecalho: "Endereço", renderizar: (carteira) => <><code title={carteira.endereco}>{formatarEndereco(carteira.endereco)}</code> <BotaoCopiar rotulo="Copiar endereço" value={carteira.endereco} /></> },
    { chave: "perfil", cabecalho: "Papel", renderizar: (carteira) => carteira.isRelayer ? <Selo tom="marca">Conta operacional da API</Selo> : <span className="ui-apagado">Outra carteira</span> },
    { chave: "autorizada", cabecalho: "No registro", info: "Autorizada: a carteira pode enviar operações ao registro. Só o titular autoriza ou revoga, assinando na carteira dele.", renderizar: (carteira) => <Selo tom={carteira.autorizada ? "sucesso" : "neutro"}>{carteira.autorizada ? "Autorizada" : "Não autorizada"}</Selo>, valorOrdenacao: (carteira) => (carteira.autorizada ? 1 : 0) },
    { chave: "desde", cabecalho: "Cadastrada em", prioridade: "baixo", renderizar: (carteira) => formatarDataHora(carteira.criadoEm), valorOrdenacao: (carteira) => carteira.criadoEm },
    { chave: "acoes", cabecalho: "", renderizar: (carteira) => (
      <Botao
        aria-label={`${carteira.autorizada ? "Revogar" : "Autorizar"} ${carteira.rotulo}`}
        disabled={disabled}
        onClick={() => setConfirmando({ carteira, acao: carteira.autorizada ? "revogarOperador" : "autorizarOperador" })}
        size="sm"
        variante={carteira.autorizada ? "fantasma" : "secundario"}
      >
        {carteira.autorizada ? "Revogar" : "Autorizar"}
      </Botao>
    ) }
  ];

  return (
    <>
      <CabecalhoPagina
        descricao="Quem pode operar o registro além do titular. A autorização vale no registro e só a carteira do titular a assina, no navegador: o portal nunca guarda essa chave."
        title="Carteiras"
      />
      {erro && <Aviso tom="perigo">{erro}</Aviso>}
      {mensagem && <Aviso tom="sucesso">{mensagem}</Aviso>}

      <Secao info="Carteira própria da API, usada para enviar ao registro as operações pedidas no portal. É separada da carteira do titular, cuja chave nunca fica na API." title="Conta operacional da API">
        {status.erro && <Aviso tom="perigo">{status.erro}</Aviso>}
        {status.dados && (
          <>
            <ListaChaveValor
              itens={[
                { rotulo: "Conta operacional", value: relayer?.endereco ?? "Não configurada", mono: Boolean(relayer?.endereco) },
                { rotulo: "Autorizada no registro", value: relayer?.autorizada ? "Sim" : "Não" },
                { rotulo: "Titular do registro", value: status.dados.owner, mono: true, info: "Dono do registro. Só esta carteira autoriza operadores e altera a tarifa." },
                { rotulo: "Registro pausado", value: status.dados.pausado ? "Sim" : "Não", info: "Pausado, o registro recusa novas leituras e ativações de medidores." }
              ]}
            />
            {!relayer?.endereco && <Aviso tom="perigo">A API não tem conta operacional configurada: nenhuma operação do dia a dia será executada.</Aviso>}
            {relayer?.endereco && !relayer.autorizada && (
              <Aviso tom="alerta" title="A conta operacional não está autorizada">
                As operações pedidas ao portal vão falhar com “não autorizada” até que o titular autorize o endereço acima. Cadastre-o abaixo e use “Autorizar”.
              </Aviso>
            )}
          </>
        )}
      </Secao>

      <Secao esvaziar title="Carteiras de operador">
        <TabelaDados
          legenda="Carteiras de operador"
          colunas={colunas}
          vazio={carteiras.carregando ? <Esqueleto rotulo="Carregando carteiras…" linhasTexto={3} /> : <EstadoVazio icone={<Wallet size={20} />} title="Nenhuma carteira cadastrada" />}
          ordenacaoInicial={{ chave: "rotulo", direcao: "asc" }}
          chaveLinha={(carteira) => carteira.id}
          linhas={linhas}
        />
        {carteiras.erro && <Aviso tom="perigo">{carteiras.erro}</Aviso>}
      </Secao>

      {confirmando && (
        <Aviso
          acao={
            <div className="fileira-acoes">
              <Botao onClick={() => setConfirmando(null)} size="sm" variante="fantasma">Cancelar</Botao>
              <Botao disabled={disabled} onClick={() => void assinar(confirmando.carteira, confirmando.acao)} size="sm" variante="perigo">
                Continuar e assinar na carteira
              </Botao>
            </div>
          }
          title={confirmando.acao === "autorizarOperador" ? `Autorizar ${confirmando.carteira.rotulo}?` : `Revogar ${confirmando.carteira.rotulo}?`}
          tom="alerta"
        >
          {confirmando.acao === "revogarOperador"
            ? (confirmando.carteira.isRelayer
              ? "Esta é a conta operacional da API: sem ela autorizada, nenhuma operação do portal será executada até nova autorização."
              : "A carteira deixa de poder operar o registro na próxima transação.")
            : (confirmando.carteira.isRelayer
              ? "A transação será assinada pela carteira do titular, que o navegador vai pedir para conectar."
              : "Esta carteira poderá operar o registro direto, fora das permissões do portal e sem a trilha de auditoria. Autorize apenas a conta operacional da API (e uma reserva para rotação).")}
        </Aviso>
      )}

      <Secao descricao="Cadastrar só identifica a carteira nesta lista; não a autoriza." title="Cadastrar carteira">
        <form className="emlinha-formulario" onSubmit={(evento) => void cadastrar(evento)}>
          <Campo id="carteira-endereco" info="Endereço público da carteira: 0x seguido de 40 caracteres. Para a conta operacional, use o endereço mostrado acima." rotulo="Endereço" required>
            <input autoComplete="off" onChange={(evento) => setEndereco(evento.target.value)} placeholder="0x…" value={endereco} />
          </Campo>
          <Campo id="carteira-rotulo" rotulo="Rótulo" required>
            <input autoComplete="off" maxLength={120} onChange={(evento) => setRotulo(evento.target.value)} placeholder="Ex.: API principal" value={rotulo} />
          </Campo>
          <Botao disabled={salvando || !endereco.trim() || !rotulo.trim()} type="submit">Cadastrar</Botao>
        </form>
      </Secao>

      <Secao
        descricao="Use quando uma assinatura do titular foi confirmada na rede, mas não aparece no portal."
        title="Registrar transação do titular"
      >
        <form className="emlinha-formulario" onSubmit={(evento) => void hashRegistro(evento)}>
          <Campo id="governance-hash" info="Hash da transação: 0x seguido de 64 caracteres. Aparece na atividade da carteira do titular (ex.: MetaMask). O portal confere na rede antes de registrar." rotulo="Código da transação" required>
            <input autoComplete="off" onChange={(evento) => setHash(evento.target.value)} placeholder="0x…" value={hash} />
          </Campo>
          <Botao disabled={salvando || !/^0x[0-9a-fA-F]{64}$/.test(hash.trim())} type="submit">Registrar</Botao>
        </form>
      </Secao>
    </>
  );
}
