import express from "express";
import { prisma } from "../db";
import { parseIntParam } from "../helpers";
import { authenticate } from "../middleware/auth";

export const referralsRouter = express.Router({ mergeParams: true });

referralsRouter.post("/", authenticate, async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  const { code, discountPercent, maxUses } = req.body;
  if (!code) return res.status(400).json({ error: "Missing code" });

  const discount = Number(discountPercent);
  if (!Number.isFinite(discount) || discount < 0 || discount > 100) {
    return res.status(400).json({ error: "discountPercent must be 0–100" });
  }
  const uses = Number(maxUses);
  if (!Number.isInteger(uses) || uses <= 0) {
    return res.status(400).json({ error: "maxUses must be a positive integer" });
  }

  try {
    const launch = await prisma.launch.findUnique({ where: { id: launchId } });
    if (!launch) return res.status(404).json({ error: "Launch not found" });
    if (launch.creatorId !== req.user!.id) return res.status(403).json({ error: "Not creator" });

    const referral = await prisma.referral.create({
      data: { launchId, code, discountPercent: discount, maxUses: uses },
    });
    return res.status(201).json(referral);
  } catch (err: any) {
    if (err.code === "P2002") return res.status(409).json({ error: "Duplicate code" });
    return res.status(500).json({ error: "Server error" });
  }
});

referralsRouter.get("/", authenticate, async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  try {
    const launch = await prisma.launch.findUnique({ where: { id: launchId } });
    if (!launch) return res.status(404).json({ error: "Launch not found" });
    if (launch.creatorId !== req.user!.id) return res.status(403).json({ error: "Not creator" });

    const referrals = await prisma.referral.findMany({ where: { launchId } });
    return res.status(200).json(referrals);
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});
