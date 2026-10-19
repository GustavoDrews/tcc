import type { Bill, EnergyReading, Meter } from "@tcc/types/src/index";
import {
  createWalletClient,
  custom,
  parseEventLogs,
  type Address,
  type Hash
} from "viem";
import { anvil } from "viem/chains";
import { createRegistryPublicClient, energyRegistryAbi } from "./clients";
import type { BlockchainConfig } from "./config";
import { sameAddress, selectBillsForCustomer, selectMeterIdsForCustomer } from "./customer";
import type { InjectedProvider } from "../types/window";
import { TransactionRevertedError } from "./errors";

type PublicClient = ReturnType<typeof createRegistryPublicClient>;

export interface CustomerMeterView {
  meter: Meter;
  readings: EnergyReading[];
}

export interface CustomerContext {
  account: Address;
  meters: CustomerMeterView[];
  bills: Bill[];
}

export interface PaymentResult {
  hash: Hash;
  billPaidEventFound: boolean;
}

export async function assertRegistryDeployed(publicClient: PublicClient, config: BlockchainConfig): Promise<void> {
  const chainId = await publicClient.getChainId();
  if (chainId !== config.chainId) {
    throw new Error(`Serviço conectado à rede #${chainId}; esperada a rede #${config.chainId}.`);
  }
  const bytecode = await publicClient.getBytecode({ address: config.registryAddress });
  if (!bytecode) {
    throw new Error("Registro não encontrado no endereço configurado. Contate o suporte.");
  }
}

async function readBill(publicClient: PublicClient, config: BlockchainConfig, billId: bigint): Promise<Bill> {
  return await publicClient.readContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "getBill",
    args: [billId]
  }) as Bill;
}

// Medidores: o contrato só expõe customerForMeter(meterId); varre-se 1..nextMeterId-1 e filtra pela carteira.
// Cobranças: getBillIdsForCustomer(address) + getBill(id).
export async function loadCustomerContext(
  publicClient: PublicClient,
  config: BlockchainConfig,
  account: Address
): Promise<CustomerContext> {
  const nextMeterId = await publicClient.readContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "nextMeterId"
  }) as bigint;
  if (nextMeterId > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Há medidores demais para listar com segurança nesta interface local.");
  }

  const meterIds = Array.from({ length: Number(nextMeterId - 1n) }, (_, index) => BigInt(index + 1));
  const assignments = await Promise.all(
    meterIds.map(async (meterId) => ({
      meterId,
      customer: await publicClient.readContract({
        address: config.registryAddress,
        abi: energyRegistryAbi,
        functionName: "customerForMeter",
        args: [meterId]
      }) as Address
    }))
  );

  const meters = await Promise.all(
    selectMeterIdsForCustomer(assignments, account).map(async (meterId): Promise<CustomerMeterView> => {
      const [meter, readingCount] = await Promise.all([
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getMeter",
          args: [meterId]
        }) as Promise<Meter>,
        publicClient.readContract({
          address: config.registryAddress,
          abi: energyRegistryAbi,
          functionName: "getReadingCount",
          args: [meterId]
        }) as Promise<bigint>
      ]);
      if (readingCount > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`O histórico do medidor ${meterId} é grande demais para esta interface local.`);
      }
      const readings = await Promise.all(
        Array.from({ length: Number(readingCount) }, (_, index) =>
          publicClient.readContract({
            address: config.registryAddress,
            abi: energyRegistryAbi,
            functionName: "getReading",
            args: [meterId, BigInt(index)]
          }) as Promise<EnergyReading>
        )
      );
      return { meter, readings };
    })
  );

  const billIds = await publicClient.readContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "getBillIdsForCustomer",
    args: [account]
  }) as bigint[];
  const bills = await Promise.all(billIds.map((billId) => readBill(publicClient, config, billId)));

  return { account, meters, bills: selectBillsForCustomer(bills, account) };
}

// payBill(uint256 billId) payable: valor exato da Bill em ETH nativo.
export async function submitBillPayment(
  publicClient: PublicClient,
  config: BlockchainConfig,
  account: Address,
  provider: InjectedProvider,
  billId: bigint,
  onSubmitted: (hash: Hash) => void,
  onConfirming: () => void,
  onAwaitingWallet: () => void = () => undefined
): Promise<PaymentResult> {
  const bill = await readBill(publicClient, config, billId);
  if (bill.paid) throw new Error("Esta cobrança já está paga.");
  if (!sameAddress(bill.customer, account)) {
    throw new Error("Esta cobrança não pertence à carteira conectada.");
  }

  const { request } = await publicClient.simulateContract({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    functionName: "payBill",
    args: [billId],
    value: bill.amountWei,
    account
  });
  const walletClient = createWalletClient({ account, chain: anvil, transport: custom(provider) });
  onAwaitingWallet();
  const hash = await walletClient.writeContract(request);
  onSubmitted(hash);
  onConfirming();

  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new TransactionRevertedError(hash);
  }
  const events = parseEventLogs({
    abi: energyRegistryAbi,
    eventName: "BillPaid",
    logs: receipt.logs
  });
  return { hash, billPaidEventFound: events.some((event) => (event.args as { billId?: bigint }).billId === billId) };
}

// Recibo: hash da transação payBill, obtido do evento BillPaid (billId é indexado).
export async function findBillPaymentTx(publicClient: PublicClient, config: BlockchainConfig, billId: bigint): Promise<Hash | null> {
  const logs = await publicClient.getContractEvents({
    address: config.registryAddress,
    abi: energyRegistryAbi,
    eventName: "BillPaid",
    args: { billId },
    fromBlock: 0n
  });
  return logs[0]?.transactionHash ?? null;
}
