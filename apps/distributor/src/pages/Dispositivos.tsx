import { Cpu } from "lucide-react";
import { Selo, TabelaDados, EstadoVazio, CabecalhoPagina, Secao, bytes32ParaTexto, formatarBytes32, formatarData, type Coluna, type ExportacaoCsv } from "@tcc/ui";
import type { VisaoMedidor } from "../blockchain/registro";
import { formatarVersaoFirmware } from "../meters/firmware";
import { filtroAtivacao, filtroVersaoFirmware, filtroEstadoMedidor } from "../meters/filtros";
import { rotulosPendencia, estadoMedidor, infoEstado, resumoEstado } from "../meters/estadoMedidor";

interface DispositivosProps {
  medidores: VisaoMedidor[];
}

const colunas: Array<Coluna<VisaoMedidor>> = [
  { chave: "dispositivo", cabecalho: "ID do dispositivo", renderizar: ({ medidor }) => <code>{bytes32ParaTexto(medidor.idDispositivo) ?? formatarBytes32(medidor.idDispositivo)}</code>, valorOrdenacao: ({ medidor }) => medidor.idDispositivo },
  { chave: "medidor", cabecalho: "Medidor", renderizar: ({ medidor }) => `#${medidor.id}`, valorOrdenacao: ({ medidor }) => medidor.id },
  { chave: "chave", cabecalho: "Chave de assinatura", info: "Chave pública registrada pelo medidor na ativação. Cada leitura vem assinada e só é aceita se conferir com ela.", prioridade: "baixo", renderizar: ({ medidor }) => /^0x0+$/.test(medidor.chavePublica) ? <span className="ui-apagado">Aguardando ativação</span> : <code>{formatarBytes32(medidor.chavePublica)}</code> },
  { chave: "firmware", cabecalho: "Versão do firmware", info: "Informada no cadastro do medidor. É só informativa: não há verificação do programa que o dispositivo executa.", renderizar: ({ medidor }) => medidor.versaoFirmware ? formatarVersaoFirmware(medidor.versaoFirmware) : <span className="ui-apagado">Não informada</span>, valorOrdenacao: ({ medidor }) => medidor.versaoFirmware },
  {
    chave: "situacao",
    cabecalho: "Status",
    info: infoEstado,
    renderizar: (visao) => {
      const status = estadoMedidor(visao);
      const resumo = resumoEstado(status);
      return <Selo title={status.pendencias.map((pendencia) => rotulosPendencia[pendencia]).join(" · ")} tom={resumo.tom}>{resumo.rotulo}</Selo>;
    }
  },
  { chave: "ultima", cabecalho: "Última leitura", prioridade: "baixo", renderizar: ({ leituras }) => leituras.length ? formatarData(leituras[leituras.length - 1].timestamp) : <span className="ui-apagado">Sem leitura</span> }
];

const idDispositivo = ({ medidor }: VisaoMedidor) => bytes32ParaTexto(medidor.idDispositivo) ?? medidor.idDispositivo;
const provisionado = ({ medidor }: VisaoMedidor) => !/^0x0+$/.test(medidor.chavePublica);

const exportacaoDispositivos: ExportacaoCsv<VisaoMedidor> = {
  nomeArquivo: "lumen-dispositivos",
  colunas: [
    { cabecalho: "Medidor", value: ({ medidor }) => medidor.id },
    { cabecalho: "ID do dispositivo", value: idDispositivo },
    { cabecalho: "Chave de assinatura", value: (visao) => (provisionado(visao) ? visao.medidor.chavePublica : "Aguardando ativação") },
    { cabecalho: "Versão do firmware", value: ({ medidor }) => (medidor.versaoFirmware ? formatarVersaoFirmware(medidor.versaoFirmware) : "Não informada") },
    { cabecalho: "Status", value: (visao) => resumoEstado(estadoMedidor(visao)).rotulo },
    { cabecalho: "Última leitura", value: ({ leituras }) => (leituras.length ? formatarData(leituras[leituras.length - 1].timestamp) : "") }
  ]
};

export function Dispositivos({ medidores }: DispositivosProps) {
  return (
    <>
      <CabecalhoPagina
        descricao="Identidade, chave de assinatura e versão do firmware de cada dispositivo."
        title="Dispositivos"
      />
      <Secao esvaziar>
        <TabelaDados
          legenda="Dispositivos"
          colunas={colunas}
          vazio={<EstadoVazio icone={<Cpu size={20} />} title="Nenhum dispositivo registrado" />}
          chaveLinha={({ medidor }) => medidor.id.toString()}
          exportarCsv={exportacaoDispositivos}
          filtros={[filtroEstadoMedidor, filtroAtivacao, filtroVersaoFirmware(medidores)]}
          linhas={medidores}
          busca={{ placeholder: "Buscar ID do dispositivo", texto: idDispositivo }}
        />
      </Secao>
    </>
  );
}
