import { prisma } from "../db";
import { LaunchStatus } from "../types";

export function parseIntParam(val: string): number | null {
  if (!/^\d+$/.test(val)) return null;
  const n = parseInt(val, 10);
  return isNaN(n) ? null : n;
}

export function roundCost(n: number): number {
  return Math.round(n * 1e8) / 1e8;
}

export async function computeStatus(launch: { id: number; totalSupply: number; startsAt: Date; endsAt: Date }): Promise<LaunchStatus> {
  try {
    const agg = await prisma.purchase.aggregate({
      where: { launchId: launch.id },
      _sum: { amount: true },
    });
    const totalPurchased = agg._sum?.amount ?? 0;
    const now = new Date();

    if (totalPurchased >= launch.totalSupply) return "SOLD_OUT";
    if (now < new Date(launch.startsAt))       return "UPCOMING";
    if (now > new Date(launch.endsAt))         return "ENDED";
    return "ACTIVE";
  } catch {
    return "UPCOMING";
  }
}

export async function computeStatusStrict(launch: { id: number; totalSupply: number; startsAt: Date; endsAt: Date }): Promise<LaunchStatus> {
  const agg = await prisma.purchase.aggregate({
    where: { launchId: launch.id },
    _sum: { amount: true },
  });
  const totalPurchased = agg._sum?.amount ?? 0;
  const now = new Date();

  if (totalPurchased >= launch.totalSupply) return "SOLD_OUT";
  if (now < new Date(launch.startsAt))       return "UPCOMING";
  if (now > new Date(launch.endsAt))         return "ENDED";
  return "ACTIVE";
}

export async function attachStatus(launch: any): Promise<import("../types").LaunchWithStatus> {
  const status = await computeStatus(launch);
  return { ...launch, status };
}
