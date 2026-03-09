import express from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { prisma } from "../db";

const JWT_SECRET = process.env.JWT_SECRET || "supersecretkey";

export const authRouter = express.Router();

authRouter.post("/register", async (req, res) => {
  const { email, password, name } = req.body;
  if (!email || !password || !name) {
    return res.status(400).json({ error: "Missing fields" });
  }
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { email, password: hashedPassword, name },
    });
    const token = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, {
      expiresIn: "7d",
    });
    return res
      .status(201)
      .json({ token, user: { id: user.id, email: user.email, name: user.name } });
  } catch (err: any) {
    if (err.code === "P2002") return res.status(409).json({ error: "Duplicate email" });
    return res.status(500).json({ error: "Server error" });
  }
});

authRouter.post("/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: "Missing fields" });
  }
  try {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ error: "Invalid credentials or non-existent user" });
    }
    const token = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, {
      expiresIn: "7d",
    });
    return res
      .status(200)
      .json({ token, user: { id: user.id, email: user.email, name: user.name } });
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});
