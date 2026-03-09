import express from "express";
import { prisma } from "../db";
import { parseIntParam, roundCost, computeStatusStrict } from "../helpers";
import { authenticate } from "../middleware/auth";

export const purchasesRouter = express.Router({ mergeParams: true });

purchasesRouter.post("/", authenticate, async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  const { walletAddress, txSignature, referralCode } = req.body;

  if (typeof req.body.amount !== 'number') {
    return res.status(400).json({ error: "amount must be a number" });
  }
  const amount = req.body.amount;
  if (!Number.isInteger(amount) || amount <= 0) {
    return res.status(400).json({ error: "amount must be a positive integer" });
  }
  if (!walletAddress || !txSignature) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  try {
    const launch = await prisma.launch.findUnique({
      where: { id: launchId },
      include: { tiers: true, whitelist: true },
    });
    if (!launch) return res.status(404).json({ error: "Launch not found" });

    const status = await computeStatusStrict(launch);
    if (status !== "ACTIVE") return res.status(400).json({ error: `Launch is ${status}` });

    const trimmedWalletAddress = walletAddress.trim();
    if (launch.whitelist.length > 0) {
      if (!launch.whitelist.some((w) => w.address === trimmedWalletAddress)) {
        return res.status(400).json({ error: "Wallet not whitelisted" });
      }
    }

    let referralId: number | null = null;
    let discountPercent = 0;
    if (referralCode) {
      const referral = await prisma.referral.findUnique({
        where: { launchId_code: { launchId, code: referralCode } },
      });
      if (!referral) return res.status(400).json({ error: "Invalid referral code" });
      if (referral.usedCount >= referral.maxUses) return res.status(400).json({ error: "Referral code exhausted" });
      referralId    = referral.id;
      discountPercent = referral.discountPercent;
    }

    const purchase = await prisma.$transaction(async (tx) => {

      const [userAgg, totalAgg] = await Promise.all([
        tx.purchase.aggregate({ where: { launchId, userId: req.user!.id }, _sum: { amount: true } }),
        tx.purchase.aggregate({ where: { launchId },                       _sum: { amount: true } }),
      ]);

      const userTotal  = (userAgg._sum?.amount  ?? 0) + amount;
      const grandTotal = (totalAgg._sum?.amount ?? 0) + amount;

      if (userTotal > launch.maxPerWallet) {
        throw { code: "EXCEEDS_WALLET", message: "Exceeds max per wallet for user" };
      }
      if (grandTotal > launch.totalSupply) {
        throw { code: "EXCEEDS_SUPPLY", message: "Exceeds total supply" };
      }

      let totalCost = 0;
      if (launch.tiers && launch.tiers.length > 0) {
        const alreadySold = (totalAgg._sum?.amount ?? 0);
        let position  = alreadySold;
        let remaining = amount;

        const sortedTiers = [...launch.tiers].sort((a, b) => a.minAmount - b.minAmount);

        for (const tier of sortedTiers) {
          if (remaining <= 0) break;
          const tierStart     = tier.minAmount;
          const tierEnd       = tier.maxAmount;
          const tierAvailable = Math.max(0, tierEnd - Math.max(position, tierStart));
          const take          = Math.min(remaining, tierAvailable);

          totalCost += take * tier.pricePerToken;
          position  += take;
          remaining -= take;
        }
        if (remaining > 0) totalCost += remaining * launch.pricePerToken;
      } else {
        totalCost = amount * launch.pricePerToken;
      }

      totalCost = roundCost(totalCost);

      if (referralId !== null) {
        totalCost = roundCost(totalCost * (1 - discountPercent / 100));
      }

      if (referralId !== null) {
        const updated = await tx.referral.updateMany({
          where: { id: referralId, usedCount: { lt: tx.referral.fields.maxUses } } as any,
          data:  { usedCount: { increment: 1 } },
        });
        if (updated.count === 0) {
          throw { code: "REFERRAL_EXHAUSTED", message: "Referral code exhausted" };
        }
      }

      return tx.purchase.create({
        data: {
          launchId,
          userId: req.user!.id,
          walletAddress: trimmedWalletAddress,
          amount,
          totalCost,
          txSignature,
          referralId,
        },
      });
    }, {
      isolationLevel: "Serializable",
    });

    return res.status(201).json(purchase);
  } catch (err: any) {
    if (err.code === "EXCEEDS_WALLET")    return res.status(400).json({ error: err.message });
    if (err.code === "EXCEEDS_SUPPLY")    return res.status(400).json({ error: err.message });
    if (err.code === "REFERRAL_EXHAUSTED") return res.status(400).json({ error: err.message });
    if (err.code === "P2002")             return res.status(400).json({ error: "Duplicate txSignature" });
    return res.status(500).json({ error: "Server error" });
  }
});

purchasesRouter.get("/", authenticate, async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  const page  = Math.max(1, parseInt(req.query.page  as string) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));

  try {
    const launch = await prisma.launch.findUnique({ where: { id: launchId } });
    if (!launch) return res.status(404).json({ error: "Launch not found" });

    const isCreator  = launch.creatorId === req.user!.id;
    const whereClause = isCreator ? { launchId } : { launchId, userId: req.user!.id };

    const [purchases, total] = await Promise.all([
      prisma.purchase.findMany({
        where: whereClause,
        skip:  (page - 1) * limit,
        take:  limit,
        orderBy: { createdAt: "desc" },
      }),
      prisma.purchase.count({ where: whereClause }),
    ]);

    return res.status(200).json({ purchases, total, page, limit });
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});
