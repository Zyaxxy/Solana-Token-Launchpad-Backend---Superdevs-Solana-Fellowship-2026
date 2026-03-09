import express from "express";
import { prisma } from "../db";
import { parseIntParam } from "../helpers";
import { authenticate } from "../middleware/auth";

export const whitelistRouter = express.Router({ mergeParams: true });

whitelistRouter.post("/", authenticate, async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  const { addresses } = req.body;
  if (!Array.isArray(addresses)) {
    return res.status(400).json({ error: "addresses must be an array" });
  }

  try {
    const launch = await prisma.launch.findUnique({ where: { id: launchId } });
    if (!launch) return res.status(404).json({ error: "Launch not found" });
    if (launch.creatorId !== req.user!.id) return res.status(403).json({ error: "Not creator" });

    let added = 0;
    for (const address of addresses) {
      if (typeof address !== "string" || !address.trim()) continue;
      try {
        await prisma.whitelist.create({ data: { launchId, address: address.trim() } });
        added++;
      } catch {
      }
    }

    const total = await prisma.whitelist.count({ where: { launchId } });
    return res.status(200).json({ added, total });
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});

whitelistRouter.get("/", authenticate, async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  const page  = Math.max(1, parseInt(req.query.page  as string) || 1);
  const limit = Math.min(500, Math.max(1, parseInt(req.query.limit as string) || 100));

  try {
    const launch = await prisma.launch.findUnique({ where: { id: launchId } });
    if (!launch) return res.status(404).json({ error: "Launch not found" });
    if (launch.creatorId !== req.user!.id) return res.status(403).json({ error: "Not creator" });

    const [whitelist, total] = await Promise.all([
      prisma.whitelist.findMany({
        where: { launchId },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.whitelist.count({ where: { launchId } }),
    ]);

    return res.status(200).json({
      addresses: whitelist.map((w) => w.address),
      total,
      page,
      limit,
    });
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});

whitelistRouter.delete("/:address", authenticate, async (req, res) => {
  const launchId = parseIntParam(req.params.id);
  if (launchId === null) return res.status(404).json({ error: "Launch not found" });

  try {
    const launch = await prisma.launch.findUnique({ where: { id: launchId } });
    if (!launch) return res.status(404).json({ error: "Launch not found" });
    if (launch.creatorId !== req.user!.id) return res.status(403).json({ error: "Not creator" });

    await prisma.whitelist.delete({
      where: { launchId_address: { launchId, address: req.params.address } },
    });
    return res.status(200).json({ removed: true });
  } catch (err: any) {
    if (err.code === "P2025") return res.status(404).json({ error: "Address not found in whitelist" });
    return res.status(500).json({ error: "Server error" });
  }
});
