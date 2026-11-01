import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Clock, LoaderCircle, MinusCircle } from "lucide-react";
import {
  Botao,
  BotaoCopiar,
  Dialogo,
  Campo,
  ListaChaveValor,
  Aviso,
  Etapas,
  formatarEndereco,
  formatarBytes32
} from "@tcc/ui";
import type { AcoesAdministrador } from "../App";
import type { RetratoRegistro } from "../blockchain/registro";
import { lerVersaoFirmware } from "../meters/firmware";
import {
  rascunhoVazio,
  hasFalhaRecuperavel,
  isCadastroCompleto,
  planejarCadastro,
  executarCadastro,
  rotulosPasso,
  ordemPassos,
  validarCliente,
  validarFirmware,
  validarIdentificacao,
  type ErrosRascunho,
  type RascunhoCadastro,
  type ProgressoCadastro,
  type EstadoEtapa
} from "../meters/cadastro";

type PassoAssistente = "identificacao" | "cliente" | "revisao";

const titulosPasso: Record<PassoAssistente, string> = {
  identificacao: "Identificação",
  cliente: "Cliente",
  revisao: "Revisão"
};

const rotulosFase: Record<string, string> = {
  preparando: "Validando…",
  "aguardando-carteira": "Aguardando aprovação…",
  enviada: "Enviada, aguardando confirmação…",
  confirming: "Aguardando confirmação…"
};

interface AssistenteMedidorProps {
  open: boolean;
  retrato: RetratoRegistro;
  acoes: AcoesAdministrador;
  disabled: boolean;
  onFechar: () => void;
}

const passos: PassoAssistente[] = ["identificacao", "cliente", "revisao"];

export function AssistenteMedidor({ open, retrato, acoes, disabled, onFechar }: AssistenteMedidorProps) {
  const [atual, setAtual] = useState(0);
  const [rascunho, setRascunho] = useState<RascunhoCadastro>(rascunhoVazio);
  const [erros, setErros] = useState<ErrosRascunho>({});
  const [progresso, setProgresso] = useState<ProgressoCadastro | null>(null);
  const [rodando, setRodando] = useState(false);
  const rodandoRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setAtual(0);
    setErros({});
    setProgresso(null);
    setRascunho(rascunhoVazio);
  }, [open]);

  const passo = passos[atual];
  const completo = progresso !== null && isCadastroCompleto(progresso);

  function validar(alvo: PassoAssistente): ErrosRascunho {
    const registrado = retrato.medidores.map((visao) => visao.medidor.idDispositivo);
    if (alvo === "identificacao") return { ...validarIdentificacao(rascunho, registrado), ...validarFirmware(rascunho) };
    if (alvo === "cliente") return validarCliente(rascunho);
    return { ...validarIdentificacao(rascunho, registrado), ...validarFirmware(rascunho), ...validarCliente(rascunho) };
  }

  function proximo() {
    const encontrado = validar(passo);
    setErros(encontrado);
    if (Object.keys(encontrado).length === 0) setAtual(atual + 1);
  }

  // Só navega para etapas que existem neste fluxo; o rascunho é mantido.
  function irPara(alvo: PassoAssistente) {
    const indice = passos.indexOf(alvo);
    if (indice >= 0) setAtual(indice);
  }

  function atualizarItem<K extends keyof RascunhoCadastro>(chave: K, valor: string) {
    setRascunho((anterior) => ({ ...anterior, [chave]: valor }));
    if (erros[chave]) setErros((anterior) => ({ ...anterior, [chave]: undefined }));
  }

  // Reaproveita o progresso anterior: etapas confirmadas não são reenviadas; falhas voltam à fila.
  function proximaTentativa(): ProgressoCadastro {
    if (!progresso) return planejarCadastro(rascunho);
    const plano = planejarCadastro(rascunho, progresso.idMedidor);
    const manter = (status: EstadoEtapa, recente: EstadoEtapa): EstadoEtapa =>
      status.estado === "confirmada" || (status.estado === "falhou" && status.falha.tipo === "resultado-desconhecido") ? status : recente;
    return {
      ...plano,
      identidade: progresso.identidade,
      passos: {
        cadastrar: progresso.passos.cadastrar,
        cliente: manter(progresso.passos.cliente, plano.passos.cliente)
      }
    };
  }

  async function confirmar() {
    if (rodandoRef.current || disabled) return;
    const encontrado = validar("revisao");
    setErros(encontrado);
    if (Object.keys(encontrado).length > 0) return;
    rodandoRef.current = true;
    setRodando(true);
    acoes.setOperacaoRodando(true);
    try {
      const resultado = await executarCadastro(proximaTentativa(), {
        enviar: acoes.enviar,
        encontrarRecibo: acoes.encontrarRecibo,
        lerEstadoMedidor: acoes.lerEstadoMedidor,
        onProgresso: setProgresso
      });
      setProgresso(resultado);
    } finally {
      rodandoRef.current = false;
      setRodando(false);
      acoes.setOperacaoRodando(false);
      void acoes.atualizar();
    }
  }

  const idRegistrado = progresso?.idMedidor ?? null;
  const etapaFalha = progresso ? ordemPassos.find((chave) => progresso.passos[chave].estado === "falhou") : undefined;
  // Registrado, mas a associação do cliente não entrou: o medidor existe e o cliente pode ser associado depois, pelos detalhes.
  const clientePendente = progresso !== null && progresso.idMedidor !== null && progresso.passos.cliente.estado !== "confirmada" && progresso.passos.cliente.estado !== "ignorada";
  const versaoFirmware = lerVersaoFirmware(rascunho.versaoFirmware);

  const rodape = completo ? (
    <Botao onClick={onFechar} variante="primario">Concluir</Botao>
  ) : progresso && !rodando ? (
    <>
      <Botao onClick={onFechar} variante="fantasma">Fechar e concluir depois</Botao>
      <Botao disabled={disabled} onClick={() => void confirmar()} variante="primario">
        {hasFalhaRecuperavel(progresso) ? "Tentar novamente" : "Enviar etapas pendentes"}
      </Botao>
    </>
  ) : (
    <>
      <Botao disabled={rodando} onClick={atual === 0 ? onFechar : () => setAtual(atual - 1)} variante="fantasma">
        {atual === 0 ? "Cancelar" : "Voltar"}
      </Botao>
      {passo === "revisao" ? (
        <Botao disabled={disabled} carregando={rodando} onClick={() => void confirmar()} variante="primario">
          Confirmar e enviar
        </Botao>
      ) : (
        <Botao onClick={proximo} variante="primario">Continuar</Botao>
      )}
    </>
  );

  return (
    <Dialogo
      descricao="O portal registra o medidor e, se você informar, associa o cliente."
      dispensavel={!rodando}
      rodape={rodape}
      onFechar={onFechar}
      open={open}
      size="lg"
      title="Cadastrar medidor"
    >
      <Etapas atual={progresso ? passos.length - 1 : atual} passos={passos.map((chave) => titulosPasso[chave])} />

      {disabled && !rodando && !completo && (
        <Aviso tom="alerta">Aguarde o fim das operações em andamento e o carregamento dos dados para enviar.</Aviso>
      )}

      {!progresso && passo === "identificacao" && (
        <div className="ui-formulario-grade">
          <Campo
            erro={erros.idDispositivo}
            dica="Letras, números, “.”, “_” ou “-”; até 32 caracteres."
            id="wizard-device-id"
            info="Nome gravado no firmware do medidor (ex.: ESP32-001). Aparece no monitor serial ao ligar o aparelho e no certificado dele. Precisa ser idêntico e único: com outro valor, as leituras são recusadas."
            rotulo="ID do dispositivo"
            required
          >
            <input autoComplete="off" data-autofocus onChange={(evento) => atualizarItem("idDispositivo", evento.target.value)} placeholder="ESP32-001" value={rascunho.idDispositivo} />
          </Campo>
          <Campo
            erro={erros.identidadeDispositivo}
            dica="Até 32 caracteres."
            id="wizard-identity"
            info="Campo administrativo livre, como número de série ou patrimônio. Não autentica o medidor: a chave dele é registrada depois, na ativação."
            rotulo="Identidade do dispositivo"
            required
          >
            <input autoComplete="off" onChange={(evento) => atualizarItem("identidadeDispositivo", evento.target.value)} value={rascunho.identidadeDispositivo} />
          </Campo>
          <Campo
            erro={erros.versaoFirmware}
            dica="Formato 1.2.3."
            id="wizard-firmware"
            info="Versão gravada e certificada no medidor antes da instalação. É só informativa: o registro não a usa para aceitar leituras."
            rotulo="Versão do firmware"
            required
          >
            <input autoComplete="off" onChange={(evento) => atualizarItem("versaoFirmware", evento.target.value)} placeholder="1.5.0" value={rascunho.versaoFirmware} />
          </Campo>
        </div>
      )}

      {!progresso && passo === "cliente" && (
        <Campo
          erro={erros.cliente}
          dica="Sem cliente, o medidor recebe leituras, mas não pode ser cobrado."
          id="assistente-cliente"
          info="Endereço da carteira do cliente: começa com 0x e tem 42 caracteres. O cliente copia da própria carteira (ex.: MetaMask). As cobranças do medidor vão para este endereço."
          rotulo="Carteira do cliente"
        >
          <input autoComplete="off" data-autofocus onChange={(evento) => atualizarItem("cliente", evento.target.value)} placeholder="0x…" value={rascunho.cliente} />
        </Campo>
      )}

      {!progresso && passo === "revisao" && (
        <div className="revisao">
          <div className="revisao-grupos">
            <GrupoRevisao
              itens={[
                { rotulo: "ID do dispositivo", value: rascunho.idDispositivo.trim(), mono: true },
                { rotulo: "Identidade", value: rascunho.identidadeDispositivo.trim(), mono: true },
                { rotulo: "Versão do firmware", value: versaoFirmware === null ? "—" : `${rascunho.versaoFirmware.trim().replace(/^v/, "")} (informativa)` }
              ]}
              onEditar={() => irPara("identificacao")}
              title={titulosPasso.identificacao}
            />
            <GrupoRevisao
              itens={[{ rotulo: "Carteira", value: rascunho.cliente.trim() ? formatarEndereco(rascunho.cliente.trim()) : "Não associado" }]}
              onEditar={() => irPara("cliente")}
              title={titulosPasso.cliente}
            />
          </div>
          <h3 className="subtitulo">Operações que o portal vai registrar</h3>
          <ol className="tx-plano">
            <li>{rotulosPasso.cadastrar}</li>
            {rascunho.cliente.trim() && <li>{rotulosPasso.cliente}</li>}
          </ol>
          <Aviso tom="info">
            Cada etapa é registrada separadamente. Se a associação do cliente falhar, o medidor continua registrado e o
            cliente pode ser associado depois, pelos detalhes do medidor.
          </Aviso>
        </div>
      )}

      {progresso && (
        <div className="revisao">
          <ol className="passo-estado">
            {ordemPassos.map((chave) => (
              <LinhaEtapa key={chave} rotulo={rotulosPasso[chave]} status={progresso.passos[chave]} />
            ))}
          </ol>
          {completo ? (
            <Aviso title={`Medidor #${idRegistrado} registrado`} tom="sucesso">
              O medidor passa a operacional depois que o dispositivo for ativado.
            </Aviso>
          ) : rodando ? null : clientePendente && idRegistrado !== null ? (
            <Aviso title={`Medidor #${idRegistrado} registrado, sem cliente associado`} tom="alerta">
              O medidor está registrado, mas o cliente não foi associado. Você pode tentar novamente agora ou associar o
              cliente depois, pelos detalhes do medidor.
            </Aviso>
          ) : etapaFalha ? (
            <Aviso tom="perigo">A etapa falhou e nada foi alterado. Os dados preenchidos foram mantidos.</Aviso>
          ) : null}
        </div>
      )}
    </Dialogo>
  );
}

function GrupoRevisao({ title, itens, onEditar }: { title: string; itens: Array<{ rotulo: string; value: string; mono?: boolean }>; onEditar?: () => void }) {
  return (
    <section className="revisao-grupo">
      <div className="revisao-grupo-cabeca">
        <h3>{title}</h3>
        {onEditar && <button aria-label={`Editar ${title.toLowerCase()}`} className="ui-link-botao" onClick={onEditar} type="button">Editar</button>}
      </div>
      <ListaChaveValor itens={itens} />
    </section>
  );
}

function LinhaEtapa({ rotulo, status }: { rotulo: string; status: EstadoEtapa }) {
  const icone = status.estado === "confirmada" ? <CircleCheck className="tom-sucesso" size={18} />
    : status.estado === "falhou" ? <CircleX className="tom-perigo" size={18} />
    : status.estado === "rodando" ? <LoaderCircle className="ui-girar tom-info" size={18} />
    : status.estado === "ignorada" ? <MinusCircle className="ui-apagado" size={18} />
    : <Clock className="ui-apagado" size={18} />;
  const detalhe = status.estado === "confirmada" ? (status.nota ?? "Confirmada")
    : status.estado === "falhou" ? status.falha.mensagem
    : status.estado === "rodando" ? rotulosFase[status.fase]
    : status.estado === "ignorada" ? "Não aplicável"
    : "Aguardando";
  const hash = status.estado === "confirmada" || status.estado === "rodando" ? status.hash : status.estado === "falhou" ? status.falha.hash : undefined;
  return (
    <li data-estado={status.estado}>
      <span aria-hidden>{icone}</span>
      <div>
        <strong>{rotulo}</strong>
        <span>{detalhe}</span>
        {hash && (
          <span className="passo-hash">
            <code title={hash}>{formatarBytes32(hash)}</code>
            <BotaoCopiar value={hash} />
          </span>
        )}
      </div>
    </li>
  );
}
