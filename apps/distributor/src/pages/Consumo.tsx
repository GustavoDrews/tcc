import { useMemo, useState } from "react";
import { ListaChaveValor, Aviso, CabecalhoPagina, Secao, formatarData, formatarKwh } from "@tcc/ui";
import { getConsumoWh } from "../blockchain/config";
import type { VisaoMedidor } from "../blockchain/registro";
import { SeletorIntervaloLeituras } from "../components/SeletorIntervaloLeituras";

interface ConsumoProps {
  medidores: VisaoMedidor[];
}

export function Consumo({ medidores }: ConsumoProps) {
  const [idMedidor, setIdMedidor] = useState("");
  const [indiceInicial, setIndiceInicial] = useState("");
  const [indiceFinal, setIndiceFinal] = useState("");
  const medidorSelecionado = medidores.find(({ medidor }) => medidor.id.toString() === idMedidor);
  const intervalo = useMemo(() => {
    if (!medidorSelecionado || indiceInicial === "" || indiceFinal === "") return null;
    const comeco = Number(indiceInicial);
    const fim = Number(indiceFinal);
    if (!Number.isInteger(comeco) || !Number.isInteger(fim) || comeco >= fim) {
      return { erro: "Escolha uma leitura final posterior à inicial." };
    }
    const inicial = medidorSelecionado.leituras[comeco];
    const final = medidorSelecionado.leituras[fim];
    if (!inicial || !final) return { erro: "As leituras selecionadas não existem." };
    try {
      return { comeco: inicial, fim: final, consumoWh: getConsumoWh(inicial.energiaWh, final.energiaWh) };
    } catch (erro) {
      return { erro: erro instanceof Error ? erro.message : String(erro) };
    }
  }, [medidorSelecionado, indiceInicial, indiceFinal]);

  return (
    <>
      <CabecalhoPagina
        descricao="Consumo entre duas leituras: contador final − contador inicial."
        title="Consumo"
      />
      <Secao>
        <SeletorIntervaloLeituras
          indiceFinal={indiceFinal}
          idMedidor={idMedidor}
          medidores={medidores}
          onFimAlterado={setIndiceFinal}
          onMedidorAlterado={(valor) => {
            setIdMedidor(valor);
            setIndiceInicial("");
            setIndiceFinal("");
          }}
          onInicioAlterado={setIndiceInicial}
          indiceInicial={indiceInicial}
        />
        <div className="consumo-resultado">
          {intervalo && "erro" in intervalo ? (
            <Aviso tom="perigo">{intervalo.erro}</Aviso>
          ) : intervalo && "consumoWh" in intervalo ? (
            <ListaChaveValor
              itens={[
                { rotulo: "Leitura inicial", value: `${formatarKwh(intervalo.comeco.energiaWh)} · ${formatarData(intervalo.comeco.timestamp)}` },
                { rotulo: "Leitura final", value: `${formatarKwh(intervalo.fim.energiaWh)} · ${formatarData(intervalo.fim.timestamp)}` },
                { rotulo: "Consumo no período", value: <strong className="enfase-valor">{formatarKwh(intervalo.consumoWh)}</strong> }
              ]}
            />
          ) : (
            <p className="ui-apagado">Selecione um medidor e duas leituras para calcular o consumo.</p>
          )}
        </div>
      </Secao>
    </>
  );
}
