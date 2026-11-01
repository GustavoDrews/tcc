import { useState, type FormEvent } from "react";
import { Gauge, Plus } from "lucide-react";
import {
  Selo,
  Botao,
  TabelaDados,
  Dialogo,
  EstadoVazio,
  Campo,
  Dica,
  ListaChaveValor,
  Aviso,
  CabecalhoPagina,
  Secao,
  Esqueleto,
  bytes32ParaTexto,
  formatarEndereco,
  formatarBytes32,
  formatarData,
  formatarKwh,
  formatarMili,
  decimalCsv,
  type Coluna,
  type ExportacaoCsv
} from "@tcc/ui";
import type { AcoesAdministrador } from "../App";
import { PERMISSOES, type Permissao } from "../auth/permissoes";
import type { VisaoMedidor, RetratoRegistro } from "../blockchain/registro";
import { AssistenteMedidor } from "../components/AssistenteMedidor";
import { formatarVersaoFirmware, lerVersaoFirmware } from "../meters/firmware";
import { filtroCliente, filtroVersaoFirmware } from "../meters/filtros";
import { explicacoesPendencia, rotulosPendencia, estadoMedidor, infoEstado, resumoEstado } from "../meters/estadoMedidor";

interface MedidoresProps {
  medidores: VisaoMedidor[];
  retrato: RetratoRegistro | null;
  acoes: AcoesAdministrador;
  disabled: boolean;
  carregando: boolean;
  onAssociar: (idMedidor: bigint, cliente: string) => void;
  onDefinirAtivo: (idMedidor: bigint, ativo: boolean) => void;
  onTrocaCliente: (idMedidor: bigint, acao: "aplicar" | "cancelar") => void;
  onRegularizarViolacao: (idMedidor: bigint, motivo: string) => void;
  // Correção da versão de firmware informada no cadastro (campo informativo).
  onDefinirVersaoFirmware: (idMedidor: bigint, versao: bigint) => void;
  // Sem a prop, tudo aparece.
  pode?: (permissao: Permissao) => boolean;
}

const permitirTodos = () => true;

export function rotuloDispositivo(visao: VisaoMedidor): string {
  return bytes32ParaTexto(visao.medidor.idDispositivo) ?? formatarBytes32(visao.medidor.idDispositivo);
}

const opcoesFiltroEstado = [
  { value: "operacionais", rotulo: "Operacionais" },
  { value: "aguardando-ativacao", rotulo: "Aguardando ativação" },
  { value: "inativos", rotulo: "Inativos" },
  { value: "violacao", rotulo: "Com violação" }
];

const exportacaoMedidores: ExportacaoCsv<VisaoMedidor> = {
  nomeArquivo: "lumen-medidores",
  colunas: [
    { cabecalho: "Medidor", value: (visao) => visao.medidor.id },
    { cabecalho: "ID do dispositivo", value: rotuloDispositivo },
    { cabecalho: "Chave de assinatura", value: (visao) => (/^0x0+$/.test(visao.medidor.chavePublica) ? "Aguardando ativação" : visao.medidor.chavePublica) },
    { cabecalho: "Status", value: (visao) => resumoEstado(estadoMedidor(visao)).rotulo },
    { cabecalho: "Cliente", value: (visao) => visao.cliente ?? "" },
    { cabecalho: "Versão do firmware", value: (visao) => (visao.medidor.versaoFirmware ? formatarVersaoFirmware(visao.medidor.versaoFirmware) : "") },
    { cabecalho: "Contador (kWh)", value: (visao) => (visao.leituras.length ? decimalCsv(visao.leituras[visao.leituras.length - 1].energiaWh, 3) : null) },
    { cabecalho: "Última leitura", value: (visao) => (visao.leituras.length ? formatarData(visao.leituras[visao.leituras.length - 1].timestamp) : "") }
  ]
};

export function Medidores({ medidores, retrato, acoes, disabled, carregando, onAssociar, onDefinirAtivo, onTrocaCliente, onRegularizarViolacao, onDefinirVersaoFirmware, pode = permitirTodos }: MedidoresProps) {
  const [assistenteAberto, setAssistenteAberto] = useState(false);
  const [idDetalhe, setIdDetalhe] = useState<bigint | null>(null);
  const detalhe = medidores.find((visao) => visao.medidor.id === idDetalhe) ?? null;

  const colunas: Array<Coluna<VisaoMedidor>> = [
    { chave: "id", cabecalho: "ID", renderizar: (visao) => <strong>#{visao.medidor.id.toString()}</strong>, valorOrdenacao: (visao) => visao.medidor.id },
    { chave: "dispositivo", cabecalho: "ID do dispositivo", renderizar: (visao) => <code>{rotuloDispositivo(visao)}</code>, valorOrdenacao: rotuloDispositivo },
    {
      chave: "situacao",
      cabecalho: "Status",
      info: infoEstado,
      renderizar: (visao) => {
        const status = estadoMedidor(visao);
        const resumo = resumoEstado(status);
        return <Selo title={status.pendencias.map((pendencia) => rotulosPendencia[pendencia]).join(" · ")} tom={resumo.tom}>{resumo.rotulo}</Selo>;
      },
      valorOrdenacao: (visao) => resumoEstado(estadoMedidor(visao)).rotulo
    },
    { chave: "cliente", cabecalho: "Cliente", renderizar: (visao) => visao.cliente ? <code title={visao.cliente}>{formatarEndereco(visao.cliente)}</code> : <span className="ui-apagado">Não associado</span>, valorOrdenacao: (visao) => visao.cliente ?? "" },
    { chave: "firmware", cabecalho: "Firmware", prioridade: "baixo", renderizar: (visao) => visao.medidor.versaoFirmware ? formatarVersaoFirmware(visao.medidor.versaoFirmware) : <span className="ui-apagado">—</span>, valorOrdenacao: (visao) => visao.medidor.versaoFirmware },
    { chave: "energia", cabecalho: "Contador", info: "Energia total medida desde a instalação, pela última leitura. Nunca diminui.", align: "fim", prioridade: "baixo", renderizar: (visao) => visao.leituras.length ? formatarKwh(visao.leituras[visao.leituras.length - 1].energiaWh) : <span className="ui-apagado">—</span>, valorOrdenacao: (visao) => visao.leituras.at(-1)?.energiaWh ?? null },
    { chave: "ultima", cabecalho: "Última leitura", prioridade: "baixo", renderizar: (visao) => visao.leituras.length ? formatarData(visao.leituras[visao.leituras.length - 1].timestamp) : <span className="ui-apagado">Sem leitura</span>, valorOrdenacao: (visao) => visao.leituras.at(-1)?.timestamp ?? null },
    {
      chave: "acoes",
      cabecalho: "",
      renderizar: (visao) => <Botao onClick={() => setIdDetalhe(visao.medidor.id)} size="sm" variante="fantasma">Detalhes</Botao>
    }
  ];

  return (
    <>
      <CabecalhoPagina
        acoes={pode(PERMISSOES.medidoresRegistrar)
          ? (
            <Botao disabled={disabled || !retrato} icone={<Plus aria-hidden size={16} />} onClick={() => setAssistenteAberto(true)} variante="primario">
              Cadastrar medidor
            </Botao>
          )
          : undefined}
        descricao="Medidores cadastrados, com o dispositivo, a versão do firmware informada e o cliente associado."
        title="Medidores"
      />
      <Secao esvaziar>
        <TabelaDados
          legenda="Medidores registrados"
          colunas={colunas}
          vazio={
            carregando
              ? <Esqueleto rotulo="Carregando medidores…" linhasTexto={4} />
              : <EstadoVazio icone={<Gauge size={20} />} title="Nenhum medidor registrado">Cadastre o primeiro medidor para começar a receber leituras.</EstadoVazio>
          }
          filtros={[{
            rotulo: "Status",
            opcoes: opcoesFiltroEstado,
            predicado: (visao, valor) => {
              const status = estadoMedidor(visao);
              if (valor === "operacionais") return status.operacional;
              if (valor === "aguardando-ativacao") return status.pendencias.includes("aguardando-ativacao");
              if (valor === "inativos") return status.pendencias.includes("inativo");
              return status.violacao;
            }
          }, filtroCliente, filtroVersaoFirmware(medidores)]}
          exportarCsv={exportacaoMedidores}
          ordenacaoInicial={{ chave: "id", direcao: "asc" }}
          onCliqueLinha={(visao) => setIdDetalhe(visao.medidor.id)}
          chaveLinha={(visao) => visao.medidor.id.toString()}
          linhas={medidores}
          busca={{ placeholder: "Buscar por medidor, dispositivo ou cliente", texto: (visao) => `#${visao.medidor.id} ${rotuloDispositivo(visao)} ${visao.cliente ?? ""}` }}
        />
      </Secao>

      {retrato && pode(PERMISSOES.medidoresRegistrar) && (
        <AssistenteMedidor
          acoes={acoes}
          disabled={disabled}
          onFechar={() => setAssistenteAberto(false)}
          open={assistenteAberto}
          retrato={retrato}
        />
      )}

      {detalhe && (
        <DetalheMedidor
          pode={pode}
          disabled={disabled}
          onAssociar={onAssociar}
          onFechar={() => setIdDetalhe(null)}
          agora={retrato?.timestampChain ?? 0n}
          onRegularizarViolacao={onRegularizarViolacao}
          onTrocaCliente={onTrocaCliente}
          onDefinirAtivo={onDefinirAtivo}
          onDefinirVersaoFirmware={onDefinirVersaoFirmware}
          visao={detalhe}
        />
      )}
    </>
  );
}

function DetalheMedidor({
  visao,
  disabled,
  onFechar,
  onAssociar,
  onDefinirAtivo,
  onDefinirVersaoFirmware,
  onTrocaCliente,
  onRegularizarViolacao,
  pode,
  agora
}: {
  pode: (permissao: Permissao) => boolean;
  visao: VisaoMedidor;
  disabled: boolean;
  agora: bigint;
  onTrocaCliente: MedidoresProps["onTrocaCliente"];
  onRegularizarViolacao: MedidoresProps["onRegularizarViolacao"];
  onFechar: () => void;
  onDefinirVersaoFirmware: MedidoresProps["onDefinirVersaoFirmware"];
  onAssociar: (idMedidor: bigint, cliente: string) => void;
  onDefinirAtivo: (idMedidor: bigint, ativo: boolean) => void;
}) {
  const [cliente, setCliente] = useState(visao.cliente ?? "");
  const [confirmarAlternancia, setConfirmarAlternancia] = useState(false);
  const [motivoViolacao, setMotivoViolacao] = useState("");
  const [confirmarViolacao, setConfirmarViolacao] = useState(false);
  // Com cliente atual, a troca vira uma proposta em aviso público: pede confirmação antes da escrita.
  const [confirmarCliente, setConfirmarCliente] = useState(false);
  const [textoVersao, setTextoVersao] = useState(visao.medidor.versaoFirmware ? formatarVersaoFirmware(visao.medidor.versaoFirmware).replace(/^v/, "") : "");
  const [erroVersao, setErroVersao] = useState("");
  const status = estadoMedidor(visao);
  const resumo = resumoEstado(status);
  const { medidor, trocaCliente } = visao;
  const trocaPendente = !/^0x0+$/.test(trocaCliente.cliente);
  // Primeiro cliente e troca de cliente são permissões distintas (como nas rotas da API).
  const podeAssociar = pode(visao.cliente ? PERMISSOES.trocaCliente : PERMISSOES.clienteAssociar);
  const podeDefinirVersao = pode(PERMISSOES.medidoresDefinirVersaoFirmware);
  const podeDefinirAtivo = pode(PERMISSOES.medidoresDefinirAtivo);

  return (
    <Dialogo
      descricao={<Selo tom={resumo.tom}>{resumo.rotulo}</Selo>}
      onFechar={onFechar}
      open
      size="lg"
      title={`Medidor #${medidor.id} · ${rotuloDispositivo(visao)}`}
    >
      {status.pendencias.length > 0 && (
        <Aviso
          title="Este medidor não aceita leituras no momento"
          tom="alerta"
        >
          <ul className="problema-lista">
            {status.pendencias.map((pendencia) => <li key={pendencia}><strong>{rotulosPendencia[pendencia]}:</strong> {explicacoesPendencia[pendencia]}</li>)}
          </ul>
        </Aviso>
      )}

      <ListaChaveValor
        itens={[
          { rotulo: "ID do dispositivo", value: formatarBytes32(medidor.idDispositivo), mono: true },
          { rotulo: "Identidade", value: bytes32ParaTexto(medidor.identidadeDispositivo) ?? formatarBytes32(medidor.identidadeDispositivo), mono: true, info: "Campo administrativo do cadastro, como número de série ou patrimônio. Não autentica o medidor." },
          { rotulo: "Chave de assinatura", value: /^0x0+$/.test(medidor.chavePublica) ? "Não ativada" : formatarBytes32(medidor.chavePublica), mono: true, info: "Chave pública que o medidor registra na ativação. Cada leitura vem assinada e só é aceita se a assinatura conferir com esta chave." },
          { rotulo: "Versão do firmware", value: medidor.versaoFirmware ? formatarVersaoFirmware(medidor.versaoFirmware) : "Não informada", info: "Informada no cadastro. É só informativa: não há verificação do programa que o medidor executa." },
          { rotulo: "Registrado em", value: formatarData(medidor.registradoEm) },
          { rotulo: "Nº da última leitura", value: medidor.ultimaSequencia.toString(), info: "Cada leitura tem um número maior que a anterior; uma leitura repetida ou antiga é recusada." },
          { rotulo: "Contador acumulado", value: formatarKwh(medidor.ultimaEnergiaWh), info: "Energia total medida desde a instalação. Nunca diminui; a cobrança usa a diferença entre duas leituras." },
          { rotulo: "Violação", value: medidor.violacaoDetectada ? "Detectada · aguardando vistoria" : "Não detectada", info: "Aviso do medidor de abertura ou adulteração. Fica marcado até a regularização após a vistoria em campo." }
        ]}
      />

      {medidor.violacaoDetectada && (
        <Aviso title="Violação registrada pelo medidor" tom="perigo">
          <p>
            As leituras continuam sendo aceitas, com a marcação de violação. Depois que a manutenção vistoriar o medidor no local,
            regularize aqui: o medidor volta a enviar leituras sem violação na próxima consulta ao serviço de leituras (até 5 minutos;
            reiniciá-lo antecipa). O histórico continua marcado e o motivo fica gravado no registro.
          </p>
          {!pode(PERMISSOES.violacaoRegularizar) && <p>A regularização é feita por gerente ou administrador.</p>}
          {pode(PERMISSOES.violacaoRegularizar) && <form
            className="emlinha-formulario"
            onSubmit={(evento: FormEvent<HTMLFormElement>) => {
              evento.preventDefault();
              setConfirmarViolacao(true);
            }}
          >
            <Campo
              id={`motivo-violacao-${medidor.id}`}
              info="Fica gravado no registro junto com a regularização e não pode ser apagado. Cite a ordem de serviço ou o lacre conferido."
              rotulo="Motivo da regularização"
              required
            >
              <input onChange={(evento) => { setMotivoViolacao(evento.target.value); setConfirmarViolacao(false); }} placeholder="Ex.: OS 123, lacre conferido" value={motivoViolacao} />
            </Campo>
            {confirmarViolacao ? (
              <div className="confirmar-emlinha" role="group" aria-label="Confirmar regularização">
                <span>Confirma que a vistoria em campo foi feita? A regularização fica gravada no registro e não pode ser desfeita.</span>
                <Botao onClick={() => setConfirmarViolacao(false)} size="sm" variante="fantasma">Cancelar</Botao>
                <Botao
                  disabled={disabled}
                  onClick={() => {
                    setConfirmarViolacao(false);
                    onRegularizarViolacao(medidor.id, motivoViolacao.trim());
                  }}
                  size="sm"
                  variante="perigo"
                >
                  Confirmar regularização
                </Botao>
              </div>
            ) : (
              <Botao disabled={disabled || !motivoViolacao.trim()} type="submit">Regularizar após vistoria</Botao>
            )}
          </form>}
        </Aviso>
      )}

      {trocaPendente && (
        <Aviso
          acao={pode(PERMISSOES.trocaCliente)
            ? (
              <div className="fileira-acoes">
                <Botao disabled={disabled || agora < trocaCliente.efetivaEm} onClick={() => onTrocaCliente(medidor.id, "aplicar")} size="sm">Aplicar troca</Botao>
                <Botao disabled={disabled} onClick={() => onTrocaCliente(medidor.id, "cancelar")} size="sm" variante="fantasma">Cancelar troca</Botao>
              </div>
            )
            : undefined}
          title="Troca de cliente em aviso"
        >
          Nova carteira <code title={trocaCliente.cliente}>{formatarEndereco(trocaCliente.cliente)}</code>. Vale a partir de{" "}
          {formatarData(trocaCliente.efetivaEm)}, ou antes, se o cliente atual aceitar no portal dele.
        </Aviso>
      )}

      {(podeAssociar || podeDefinirVersao || podeDefinirAtivo) && <div className="detalhe-acoes">
        {podeAssociar && <form
          className="emlinha-formulario"
          onSubmit={(evento: FormEvent<HTMLFormElement>) => {
            evento.preventDefault();
            if (visao.cliente) setConfirmarCliente(true);
            else onAssociar(medidor.id, cliente);
          }}
        >
          <Campo
            dica={visao.cliente
              ? "Emita antes a cobrança do cliente atual: o consumo até a troca não poderá ser cobrado do novo."
              : "Depois de associado, trocar a carteira exige aviso público de 7 dias."}
            id={`cliente-${medidor.id}`}
            info={visao.cliente
              ? "Endereço da carteira do cliente: começa com 0x e tem 42 caracteres. O cliente copia da própria carteira (ex.: MetaMask). A troca fica em aviso público por 7 dias, ou vale antes se o cliente atual aceitar no portal dele. Cobranças já emitidas não mudam."
              : "Endereço da carteira do cliente: começa com 0x e tem 42 caracteres. O cliente copia da própria carteira (ex.: MetaMask). As cobranças do medidor vão para este endereço."}
            rotulo={visao.cliente ? "Nova carteira do cliente" : "Carteira do cliente"}
          >
            <input autoComplete="off" onChange={(evento) => { setCliente(evento.target.value); setConfirmarCliente(false); }} placeholder="0x…" value={cliente} />
          </Campo>
          {confirmarCliente ? (
            <div className="confirmar-emlinha" role="group" aria-label="Confirmar troca de cliente">
              <span>Propor a troca? Ela fica em aviso público por 7 dias (ou vale antes, se o cliente atual aceitar).</span>
              <Botao onClick={() => setConfirmarCliente(false)} size="sm" variante="fantasma">Cancelar</Botao>
              <Botao
                disabled={disabled}
                onClick={() => {
                  setConfirmarCliente(false);
                  onAssociar(medidor.id, cliente);
                }}
                size="sm"
                variante="perigo"
              >
                Confirmar proposta
              </Botao>
            </div>
          ) : (
            <Botao disabled={disabled || !cliente.trim()} type="submit">{visao.cliente ? "Propor troca" : "Associar"}</Botao>
          )}
        </form>}
        {podeDefinirVersao && <form
          className="emlinha-formulario"
          onSubmit={(evento: FormEvent<HTMLFormElement>) => {
            evento.preventDefault();
            const versao = lerVersaoFirmware(textoVersao);
            if (versao === null) {
              setErroVersao("Use o formato 1.2.3 (depois do primeiro ponto, cada parte vai até 99).");
              return;
            }
            setErroVersao("");
            onDefinirVersaoFirmware(medidor.id, versao);
          }}
        >
          <Campo
            erro={erroVersao}
            dica="Formato 1.2.3."
            id={`firmware-version-${medidor.id}`}
            info="Só corrige o cadastro: não muda o programa do medidor nem a aceitação de leituras."
            rotulo="Versão do firmware"
            required
          >
            <input autoComplete="off" onChange={(evento) => { setTextoVersao(evento.target.value); setErroVersao(""); }} placeholder="1.5.0" value={textoVersao} />
          </Campo>
          <Botao disabled={disabled || !textoVersao.trim() || lerVersaoFirmware(textoVersao) === medidor.versaoFirmware} type="submit">Corrigir versão</Botao>
        </form>}
        {podeDefinirAtivo && <div>
          {confirmarAlternancia ? (
            <div className="confirmar-emlinha">
              <span>{medidor.ativo ? "Desativar? O medidor deixará de aceitar novas leituras." : "Ativar o medidor?"}</span>
              <Botao onClick={() => setConfirmarAlternancia(false)} size="sm" variante="fantasma">Cancelar</Botao>
              <Botao
                disabled={disabled}
                onClick={() => {
                  setConfirmarAlternancia(false);
                  onDefinirAtivo(medidor.id, !medidor.ativo);
                }}
                size="sm"
                variante={medidor.ativo ? "perigo" : "primario"}
              >
                Confirmar
              </Botao>
            </div>
          ) : (
            <Botao disabled={disabled} onClick={() => setConfirmarAlternancia(true)} variante={medidor.ativo ? "perigo" : "secundario"}>
              {medidor.ativo ? "Desativar medidor" : "Ativar medidor"}
            </Botao>
          )}
          <small className="ui-campo-sugestao">Desativar só bloqueia o registro de novas leituras; não corta o fornecimento de energia.</small>
        </div>}
      </div>}

      <h3 className="subtitulo">Leituras ({visao.leituras.length})</h3>
      {visao.leituras.length === 0 ? (
        <p className="ui-apagado">Este medidor ainda não tem leituras.</p>
      ) : (
        <div className="ui-tabela-rolagem">
          <table className="ui-tabela ui-tabela-compacto ui-tabela-responsivo">
            <thead>
              <tr><th>Nº</th><th>Horário</th><th className="ui-alinhar-fim">Contador</th><th className="ui-alinhar-fim">Potência</th><th className="ui-alinhar-fim">Tensão</th><th className="ui-alinhar-fim"><abbr title="Fator de potência">FP</abbr><Dica rotulo="Fator de potência">De 0 a 1: quanto da energia entregue vira trabalho útil. Perto de 1 é o esperado; valores baixos indicam carga indutiva, como motores.</Dica></th><th>Violação</th></tr>
            </thead>
            <tbody>
              {visao.leituras.slice().reverse().slice(0, 20).map((leitura) => (
                <tr key={leitura.sequencia.toString()}>
                  <td data-rotulo="Nº">{leitura.sequencia.toString()}</td>
                  <td className="ui-semquebra" data-rotulo="Horário">{formatarData(leitura.timestamp)}</td>
                  <td className="ui-alinhar-fim" data-rotulo="Contador">{formatarKwh(leitura.energiaWh)}</td>
                  <td className="ui-alinhar-fim" data-rotulo="Potência">{formatarMili(leitura.potenciaAtivaMw, "W")}</td>
                  <td className="ui-alinhar-fim" data-rotulo="Tensão">{formatarMili(leitura.tensaoMv, "V")}</td>
                  <td className="ui-alinhar-fim" data-rotulo="Fator de potência">{(leitura.fatorPotencia / 1000).toFixed(3).replace(".", ",")}</td>
                  <td data-rotulo="Violação">{leitura.violacaoDetectada ? <Selo tom="perigo">Sim</Selo> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {visao.leituras.length > 20 && <p className="ui-apagado">Exibindo as 20 leituras mais recentes.</p>}
        </div>
      )}
    </Dialogo>
  );
}
