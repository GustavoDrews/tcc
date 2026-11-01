// Mesmos nomes de services/api/src/tcc_api/security/rbac.py. Interface não é autorização: a tela só esconde o que
// /autenticacao/eu não lista, e a API confere o perfil em cada rota.
export const PERMISSOES = {
  usuariosGerenciar: "usuarios.gerenciar",
  auditoriaLer: "auditoria.ler",
  carteirasGerenciar: "carteiras.gerenciar",
  governancaConfirmar: "governanca.confirmar",
  medidoresRegistrar: "medidores.registrar",
  clienteAssociar: "cliente.associar",
  cobrancasCriar: "cobrancas.criar",
  cobrancasCancelar: "cobrancas.cancelar",
  medidoresDefinirAtivo: "medidores.definir_ativo",
  medidoresDefinirVersaoFirmware: "medidores.definir_versao_firmware",
  violacaoRegularizar: "violacao.regularizar",
  trocaCliente: "cliente.trocar",
  operacoesLerTodas: "operacoes.ler_todas",
  operacoesLerProprias: "operacoes.ler_proprias",
  medidoresLer: "medidores.ler",
  cobrancasLer: "cobrancas.ler",
  relatoriosLer: "relatorios.ler",
  tarifaDefinir: "tarifa.definir"
} as const;

export type Permissao = (typeof PERMISSOES)[keyof typeof PERMISSOES];
export type Perfil = "administrador" | "gerente" | "funcionario";

export const rotulosPerfil: Record<Perfil, string> = {
  administrador: "Administrador",
  gerente: "Gerente",
  funcionario: "Funcionário"
};
