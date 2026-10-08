import { formatEther } from "viem";

export function formatDate(timestamp: bigint): string {
  return new Date(Number(timestamp) * 1000).toLocaleString("pt-BR");
}

export function formatAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function formatEth(amountWei: bigint): string {
  return `${formatEther(amountWei)} ETH`;
}

export function formatBytes32(value: `0x${string}`): string {
  return value.length > 18 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}

export function formatWei(amountWei: bigint): string {
  return `${amountWei.toLocaleString("pt-BR")} wei`;
}

export function formatWh(energyWh: bigint): string {
  return `${energyWh.toLocaleString("pt-BR")} Wh`;
}
