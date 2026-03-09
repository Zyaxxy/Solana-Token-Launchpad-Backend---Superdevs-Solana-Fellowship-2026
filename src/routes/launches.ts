import express from "express";
import { prisma } from "../db";
import { parseIntParam, attachStatus } from "../helpers";
import { authenticate } from "../middleware/auth";

export const launchesRouter = express.Router();

launchesRouter.post("/", authenticate, async (req, res) => {
  const {
    name, symbol, totalSupply, pricePerToken,
    startsAt, endsAt, maxPerWallet, description,
    tiers, vesting,
  } = req.body;

  if (!name || !symbol || totalSupply == null || pricePerToken == null ||
      !startsAt || !endsAt || maxPerWallet == null) {
    return res.status(400).json({ error: "Missing fields" });
  }

  const supply  = Number(totalSupply);
  const price   = Number(pricePerToken);
  const maxWallet = Number(maxPerWallet);
  if (!Number.isFinite(supply) || supply <= 0 || !Number.isInteger(supply)) return res.status(400).json({ error: "Invalid totalSupply" });
  if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: "Invalid pricePerToken" });
  if (!Number.isFinite(maxWallet) || maxWallet <= 0 || !Number.isInteger(maxWallet)) return res.status(400).json({ error: "Invalid maxPerWallet" });

  const start = new Date(startsAt);
  const end   = new Date(endsAt);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    return res.status(400).json({ error: "Invalid date format" });
  }
  if (start >= end) {
    return res.status(400).json({ error: "startsAt must be before endsAt" });
  }

  if (tiers) {
    if (!Array.isArray(tiers)) return res.status(400).json({ error: "tiers must be an array" });
    for (const t of tiers) {
      const tp = Number(t.pricePerToken);
      if (!Number.isFinite(tp) || tp <= 0) return res.status(400).json({ error: "Invalid tier pricePerToken" });
      if (Number(t.minAmount) >= Number(t.maxAmount)) return res.status(400).json({ error: "Tier minAmount must be < maxAmount" });
    }
  }
  if (vesting) {
    const tge = Number(vesting.tgePercent);
    const vestDays = Number(vesting.vestingDays);
    if (!Number.isFinite(tge) || tge < 0 || tge > 100) {
      return res.status(400).json({ error: "tgePercent must be 0–100" });
    }
    if (vestDays === 0 && tge !== 100) {
      return res.status(400).json({ error: "If vestingDays is 0, tgePercent must be 100" });
    }
  }

  try {
    const launch = await prisma.launch.create({
      data: {
        creatorId: req.user!.id,
        name, symbol,
        totalSupply: supply,
        pricePerToken: price,
        maxPerWallet: maxWallet,
        description,
        startsAt: start,
        endsAt: end,
        tiers:   tiers   ? { create: tiers }   : undefined,
        vesting: vesting ? { create: vesting } : undefined,
      },
      include: { tiers: true, vesting: true },
    });
    return res.status(201).json(await attachStatus(launch));
  } catch (err: any) {
    return res.status(500).json({ error: "Server error" });
  }
});

launchesRouter.get("/", async (req, res) => {
  try {
    const page  = Math.max(1, parseInt(req.query.page  as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 10));
    const statusFilter = req.query.status as string | undefined;

    const dbLaunches = await prisma.launch.findMany({
      include: { tiers: true, vesting: true },
      orderBy: { startsAt: "desc" },
    });

    const launchesWithStatus = await Promise.all(dbLaunches.map(attachStatus));

    const filtered = statusFilter
      ? launchesWithStatus.filter((l) => l.status === statusFilter)
      : launchesWithStatus;

    const total      = filtered.length;
    const startIndex = (page - 1) * limit;
    const paginated  = filtered.slice(startIndex, startIndex + limit);

    return res.status(200).json({ launches: paginated, total, page, limit });
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});

launchesRouter.get("/:id", async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  try {
    const launch = await prisma.launch.findUnique({
      where: { id: launchId },
      include: { tiers: true, vesting: true },
    });
    if (!launch) return res.status(404).json({ error: "Launch not found" });
    return res.status(200).json(await attachStatus(launch));
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});

launchesRouter.put("/:id", authenticate, async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  try {
    const launch = await prisma.launch.findUnique({ where: { id: launchId } });
    if (!launch) return res.status(404).json({ error: "Launch not found" });
    if (launch.creatorId !== req.user!.id) return res.status(403).json({ error: "Not the creator" });

    const { name, symbol, description, endsAt, maxPerWallet } = req.body;

    let parsedEnd: Date | undefined;
    if (endsAt) {
      parsedEnd = new Date(endsAt);
      if (isNaN(parsedEnd.getTime())) return res.status(400).json({ error: "Invalid date format" });
      if (parsedEnd <= launch.startsAt) return res.status(400).json({ error: "endsAt must be after startsAt" });
    }

    let parsedMax: number | undefined;
    if (maxPerWallet != null) {
      parsedMax = Number(maxPerWallet);
      if (!Number.isFinite(parsedMax) || parsedMax <= 0) return res.status(400).json({ error: "Invalid maxPerWallet" });
    }

    const updated = await prisma.launch.update({
      where: { id: launchId },
      data: {
        ...(name        !== undefined && { name }),
        ...(symbol      !== undefined && { symbol }),
        ...(description !== undefined && { description }),
        ...(parsedEnd   && { endsAt: parsedEnd }),
        ...(parsedMax   && { maxPerWallet: parsedMax }),
      },
    });
    return res.status(200).json(updated);
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});
