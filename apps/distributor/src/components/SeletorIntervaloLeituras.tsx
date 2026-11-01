import { formatarData, formatarKwh } from "@tcc/ui";
import type { VisaoMedidor } from "../blockchain/registro";

interface SeletorIntervaloLeiturasProps {
  medidores: VisaoMedidor[];
  idMedidor: string;
  indiceInicial: string;
  indiceFinal: string;
  onMedidorAlterado: (idMedidor: string) => void;
  onInicioAlterado: (indice: string) => void;
  onFimAlterado: (indice: string) => void;
}

export function SeletorIntervaloLeituras({
  medidores,
  idMedidor,
  indiceInicial,
  indiceFinal,
  onMedidorAlterado,
  onInicioAlterado,
  onFimAlterado
}: SeletorIntervaloLeiturasProps) {
  const medidorSelecionado = medidores.find(({ medidor }) => medidor.id.toString() === idMedidor);
  const opcoesLeitura = medidorSelecionado?.leituras.map((leitura, indice) => (
    <option key={indice} value={indice.toString()}>
      #{indice} · {formatarData(leitura.timestamp)} · {formatarKwh(leitura.energiaWh)}
    </option>
  ));

  return (
    <div className="ui-formulario-grade">
      <div className="ui-campo">
        <label htmlFor="intervalo-medidor">Medidor <span className="ui-obrigatorio" aria-hidden>*</span></label>
        <select id="intervalo-medidor" onChange={(evento) => onMedidorAlterado(evento.target.value)} value={idMedidor}>
          <option value="">Selecione…</option>
          {medidores.map(({ medidor }) => (
            <option key={medidor.id.toString()} value={medidor.id.toString()}>Medidor #{medidor.id.toString()}</option>
          ))}
        </select>
      </div>
      <div className="ui-campo">
        <label htmlFor="range-start">Leitura inicial <span className="ui-obrigatorio" aria-hidden>*</span></label>
        <select disabled={!medidorSelecionado} id="range-start" onChange={(evento) => onInicioAlterado(evento.target.value)} value={indiceInicial}>
          <option value="">Selecione…</option>
          {opcoesLeitura}
        </select>
      </div>
      <div className="ui-campo">
        <label htmlFor="range-end">Leitura final <span className="ui-obrigatorio" aria-hidden>*</span></label>
        <select disabled={!medidorSelecionado} id="range-end" onChange={(evento) => onFimAlterado(evento.target.value)} value={indiceFinal}>
          <option value="">Selecione…</option>
          {opcoesLeitura}
        </select>
      </div>
    </div>
  );
}
