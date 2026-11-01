import { useState } from "react";
import { Gauge, ShieldAlert } from "lucide-react";
import type { Address } from "viem";
import { Selo, Botao, EstadoVazio, Dica, ListaChaveValor, Aviso, CabecalhoPagina, Secao, bytes32ParaTexto, formatarBytes32, formatarData, formatarVersaoFirmware, formatarKwh, formatarMili } from "@tcc/ui";
import type { VisaoMedidorCliente } from "../blockchain/registro";
import { hasTrocaCliente, tempoAte } from "../transfer/transferencia";

interface MeusMedidoresProps {
  medidores: VisaoMedidorCliente[];
  // Horário do último bloco: o aviso da transferência segue o relógio do registro.
  agora: bigint;
  ocupado: boolean;
  // `novoCliente` é a carteira exibida, que o contrato confere contra a transferência pendente.
  onAceitarTransferencia: (idMedidor: bigint, novoCliente: Address) => void;
}

function CartaoTransferencia({ visao, agora, ocupado, onAceitar }: { visao: VisaoMedidorCliente; agora: bigint; ocupado: boolean; onAceitar: () => void }) {
  const [confirmando, setConfirmando] = useState(false);
  return (
    <div className="atualizacao-cartao atualizacao-cartao-seguranca">
      <div className="atualizacao-cartao-cabeca">
        <ShieldAlert aria-hidden size={18} />
        <strong>Transferência do medidor para outra carteira</strong>
      </div>
      <ListaChaveValor
        itens={[
          { rotulo: "Nova carteira", value: visao.trocaCliente.cliente, mono: true },
          { rotulo: "Proposta em", value: formatarData(visao.trocaCliente.propostaEm) },
          { rotulo: "Vale a partir de", value: formatarData(visao.trocaCliente.efetivaEm) }
        ]}
      />
      <Aviso tom="alerta">
        A distribuidora propôs passar este medidor para outra carteira. Sem a sua aceitação, a mudança só vale depois do aviso público
        {agora < visao.trocaCliente.efetivaEm ? ` (faltam ${tempoAte(visao.trocaCliente.efetivaEm, agora)})` : ""}.
        Se você não reconhece a mudança, fale com a distribuidora antes do prazo. Depois dele, as cobranças deste medidor passam a ser
        emitidas para a nova carteira.
      </Aviso>
      {confirmando ? (
        <div className="confirmar-emlinha">
          <span>Confirmar a transferência? Ela vale assim que a operação for confirmada.</span>
          <Botao onClick={() => setConfirmando(false)} size="sm" variante="fantasma">Voltar</Botao>
          <Botao disabled={ocupado} onClick={() => { setConfirmando(false); onAceitar(); }} size="sm" variante="primario">Confirmar transferência</Botao>
        </div>
      ) : (
        <div className="fileira-acoes">
          <Botao disabled={ocupado} onClick={() => setConfirmando(true)} variante="primario">Aceitar transferência agora</Botao>
        </div>
      )}
    </div>
  );
}

export function MeusMedidores({ medidores, agora, ocupado, onAceitarTransferencia }: MeusMedidoresProps) {
  return (
    <>
      <CabecalhoPagina descricao="Dados do seu medidor e leituras recentes." title="Medidor" />
      {medidores.length === 0 && (
        <Secao><EstadoVazio icone={<Gauge size={20} />} title="Nenhum medidor associado a esta carteira">A distribuidora precisa associar um medidor à sua carteira.</EstadoVazio></Secao>
      )}
      {medidores.map((visao) => {
        const { medidor, leituras } = visao;
        const maisRecente = leituras.at(-1);
        return (
          <Secao
            acoes={<Selo tom={medidor.ativo ? "sucesso" : "neutro"}>{medidor.ativo ? "Ativo" : "Inativo"}</Selo>}
            key={medidor.id.toString()}
            title={`Medidor #${medidor.id.toString()} · ${bytes32ParaTexto(medidor.idDispositivo) ?? formatarBytes32(medidor.idDispositivo)}`}
          >
            <ListaChaveValor
              itens={[
                { rotulo: "Contador acumulado", value: maisRecente ? formatarKwh(maisRecente.energiaWh) : "—", info: "Toda a energia medida desde a instalação. Nunca diminui: o consumo de um período é a diferença entre dois valores do contador." },
                { rotulo: "Última leitura", value: maisRecente ? formatarData(maisRecente.timestamp) : "Sem leitura" },
                { rotulo: "Versão do software", value: medidor.versaoFirmware ? formatarVersaoFirmware(medidor.versaoFirmware) : "Não informada", info: "Versão do programa gravado no medidor, informada pela distribuidora no cadastro. Serve só como referência." },
                { rotulo: "Violação", value: medidor.violacaoDetectada ? "Detectada" : "Não detectada", info: "O medidor avisa se for aberto ou adulterado. Depois de um aviso, a distribuidora precisa vistoriar o equipamento." }
              ]}
            />
            {hasTrocaCliente(visao) && (
              <CartaoTransferencia ocupado={ocupado} agora={agora} onAceitar={() => onAceitarTransferencia(medidor.id, visao.trocaCliente.cliente)} visao={visao} />
            )}
            {/* Dados de conferência: continuam disponíveis, mas fora do caminho de quem só quer ver o consumo. */}
            <details className="tecnico-detalhes">
              <summary>Detalhes técnicos</summary>
              <ListaChaveValor
                itens={[
                  { rotulo: "Leituras registradas", value: leituras.length },
                  { rotulo: "Nº da última leitura", value: medidor.ultimaSequencia.toString() },
                ]}
              />
              {leituras.length > 0 && (
                <div className="ui-tabela-rolagem">
                  <table className="ui-tabela ui-tabela-compacto ui-tabela-responsivo">
                    <caption className="ui-visualmente-oculto">Códigos de autenticação das leituras recentes</caption>
                    <thead><tr><th>Horário</th><th>Código de autenticação <Dica rotulo="Código de autenticação">Resumo único de cada leitura gravado no registro. Se qualquer valor da leitura mudasse, o código seria outro.</Dica></th></tr></thead>
                    <tbody>
                      {leituras.slice().reverse().slice(0, 10).map((leitura) => (
                        <tr key={leitura.sequencia.toString()}>
                          <td className="ui-semquebra" data-rotulo="Horário">{formatarData(leitura.timestamp)}</td>
                          <td data-rotulo="Código de autenticação"><code title={leitura.hashDados}>{formatarBytes32(leitura.hashDados)}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </details>
            {leituras.length > 0 && (
              <>
                <h3 className="subtitulo">Leituras recentes</h3>
                <div className="ui-tabela-rolagem">
                  <table className="ui-tabela ui-tabela-compacto ui-tabela-responsivo">
                    <thead><tr><th>Horário</th><th className="ui-alinhar-fim">Contador</th><th className="ui-alinhar-fim ui-col-baixo">Potência</th><th className="ui-alinhar-fim ui-col-baixo">Tensão</th></tr></thead>
                    <tbody>
                      {leituras.slice().reverse().slice(0, 10).map((leitura) => (
                        <tr key={leitura.sequencia.toString()}>
                          <td className="ui-semquebra" data-rotulo="Horário">{formatarData(leitura.timestamp)}</td>
                          <td className="ui-alinhar-fim" data-rotulo="Contador">{formatarKwh(leitura.energiaWh)}</td>
                          <td className="ui-alinhar-fim ui-col-baixo" data-rotulo="Potência">{formatarMili(leitura.potenciaAtivaMw, "W")}</td>
                          <td className="ui-alinhar-fim ui-col-baixo" data-rotulo="Tensão">{formatarMili(leitura.tensaoMv, "V")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Secao>
        );
      })}
    </>
  );
}
