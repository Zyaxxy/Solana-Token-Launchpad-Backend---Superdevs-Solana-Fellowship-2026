import { Launch } from "@prisma/client";
import express from "express";

declare global {
  namespace Express {
    interface Request {
      user?: { id: number; email: string };
    }
  }
}

export type LaunchStatus = "SOLD_OUT" | "UPCOMING" | "ENDED" | "ACTIVE";

export type LaunchWithStatus = Launch & {
  tiers?: any[];
  vesting?: any | null;
  status: LaunchStatus;
};
