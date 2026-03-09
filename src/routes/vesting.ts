import express from "express";
import { prisma } from "../db";
import { parseIntParam } from "../helpers";

export const vestingRouter = express.Router({ mergeParams: true });

vestingRouter.get("/", async (req, res) => {
  const launchId = parseIntParam((req.params as { id?: string }).id ?? "");
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  const walletAddress = (req.query.walletAddress as string)?.trim();
  if (!walletAddress) return res.status(400).json({ error: "Missing walletAddress" });

  try {
    const launch = await prisma.launch.findUnique({
      where: { id: launchId },
      include: { vesting: true },
    });
    if (!launch) return res.status(404).json({ error: "Launch not found" });

    const agg = await prisma.purchase.aggregate({
      where: { launchId, walletAddress },
      _sum:  { amount: true },
    });
    const totalPurchased = agg._sum?.amount ?? 0;

    if (!launch.vesting) {
      return res.status(200).json({
        totalPurchased,
        tgeAmount:       totalPurchased,
        cliffEndsAt:     null,
        vestedAmount:    0,
        lockedAmount:    0,
        claimableAmount: totalPurchased,
      });
    }

    const { tgePercent, cliffDays, vestingDays } = launch.vesting;

    const safeTge  = Math.min(100, Math.max(0, tgePercent));
    const tgeAmount = Math.floor(totalPurchased * (safeTge / 100));

    const cliffBase = new Date(Math.max(launch.endsAt.getTime(), Date.now()));
    const cliffEndsAt = new Date(cliffBase);
    cliffEndsAt.setDate(cliffEndsAt.getDate() + cliffDays);

    const now = new Date();
    let vestedAmount = 0;

    if (now >= cliffEndsAt && vestingDays > 0) {
      const daysSinceCliff = Math.floor(
        (now.getTime() - cliffEndsAt.getTime()) / (1000 * 60 * 60 * 24)
      );
      const vestable = totalPurchased - tgeAmount;
      vestedAmount =
        daysSinceCliff >= vestingDays
          ? vestable
          : Math.floor(vestable * (daysSinceCliff / vestingDays));
    }

    const claimableAmount = tgeAmount + vestedAmount;
    const lockedAmount    = totalPurchased - claimableAmount;

    return res.status(200).json({
      totalPurchased,
      tgeAmount,
      cliffEndsAt,
      vestedAmount,
      lockedAmount,
      claimableAmount,
    });
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});
