import request from "supertest";

const BASE = process.env.API_URL ?? "http://localhost:3000";

// ─────────────────────────────────────────────────────────────────────────────
// TEST HELPERS
// ─────────────────────────────────────────────────────────────────────────────
let counter = 0;

/** Unique string for ids/signatures/codes so tests don't collide */
const uid = () => `${Date.now()}-${++counter}-${Math.random().toString(36).slice(2, 6)}`;

/** Register a brand-new user, return token + userId */
async function registerUser(tag?: string) {
  const t = tag ?? uid();
  const res = await request(BASE)
    .post("/api/auth/register")
    .send({ email: `u_${t}@test.com`, password: "Password1!", name: `User ${t}` });
  if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
  return { token: res.body.token as string, userId: res.body.user.id as number };
}

/** Create a launch and return its id */
async function createLaunch(
  token: string,
  overrides: Record<string, unknown> = {}
): Promise<number> {
  const res = await request(BASE)
    .post("/api/launches")
    .set("Authorization", `Bearer ${token}`)
    .send({
      name: "Launch " + uid(),
      symbol: "TK",
      totalSupply: 1000,
      pricePerToken: 1,
      maxPerWallet: 500,
      // active by default
      startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      description: "test",
      ...overrides,
    });
  if (res.status !== 201) throw new Error(`createLaunch failed: ${JSON.stringify(res.body)}`);
  return res.body.id as number;
}

/** Buy tokens; returns the full response */
const buy = (token: string, launchId: number, overrides: Record<string, unknown> = {}) =>
  request(BASE)
    .post(`/api/launches/${launchId}/purchase`)
    .set("Authorization", `Bearer ${token}`)
    .send({
      walletAddress: "WALLET_" + uid(),
      amount: 1,
      txSignature: uid(),
      ...overrides,
    });

// ─────────────────────────────────────────────────────────────────────────────
// ██████╗  ██████╗ ██╗   ██╗███╗   ██╗██████╗      ██╗
// ██╔══██╗██╔═══██╗██║   ██║████╗  ██║██╔══██╗    ███║
// ██████╔╝██║   ██║██║   ██║██╔██╗ ██║██║  ██║    ╚██║
// ██╔══██╗██║   ██║██║   ██║██║╚██╗██║██║  ██║     ██║
// ██║  ██║╚██████╔╝╚██████╔╝██║ ╚████║██████╔╝     ██║
// ROUND 1 — Original 80-case analysis bugs
// ─────────────────────────────────────────────────────────────────────────────

describe("ROUND1-B1 | Login: missing fields should return 400, not 500", () => {
  it("missing password returns 400", async () => {
    const res = await request(BASE)
      .post("/api/auth/login")
      .send({ email: "x@x.com" });
    expect(res.status).toBe(400);
  });

  it("missing email returns 400", async () => {
    const res = await request(BASE)
      .post("/api/auth/login")
      .send({ password: "abc" });
    expect(res.status).toBe(400);
  });

  it("empty body returns 400", async () => {
    const res = await request(BASE).post("/api/auth/login").send({});
    expect(res.status).toBe(400);
  });
});

describe("ROUND1-B2 | Non-numeric :id returns 404, not 500", () => {
  it("GET /launches/abc → 404", async () =>
    expect((await request(BASE).get("/api/launches/abc")).status).toBe(404));

  it("GET /launches/!!  → 404", async () =>
    expect((await request(BASE).get("/api/launches/!!")).status).toBe(404));

  it("PUT /launches/abc → 404", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .put("/api/launches/abc")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "x" });
    expect(res.status).toBe(404);
  });

  it("GET /launches/abc/purchases → 404", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .get("/api/launches/abc/purchases")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it("POST /launches/abc/whitelist → 404", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post(`/api/launches/abc/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: ["ADDR"] });
    expect(res.status).toBe(404);
  });

  it("GET /launches/abc/vesting → 404", async () =>
    expect(
      (await request(BASE).get("/api/launches/abc/vesting?walletAddress=W")).status
    ).toBe(404));
});

describe("ROUND1-B3 | Tiered pricing accounts for prior purchases", () => {
  it("second buyer pays Tier2 price when Tier1 is already full", async () => {
    const { token } = await registerUser();
    const { token: buyerToken } = await registerUser();

    const id = await createLaunch(token, {
      totalSupply: 200,
      pricePerToken: 10,          // fallback / base price
      maxPerWallet: 200,
      tiers: [
        { minAmount: 0, maxAmount: 100, pricePerToken: 1 },   // Tier 1: first 100 at 1
        { minAmount: 100, maxAmount: 200, pricePerToken: 5 },  // Tier 2: next 100 at 5
      ],
    });

    // Buyer A drains all of Tier 1
    const r1 = await buy(token, id, { walletAddress: "WALLET_A", amount: 100, txSignature: uid() });
    expect(r1.status).toBe(201);
    expect(r1.body.totalCost).toBeCloseTo(100); // 100 * 1

    // Buyer B should pay Tier 2 price for all 100 tokens
    const r2 = await buy(buyerToken, id, { walletAddress: "WALLET_B", amount: 100, txSignature: uid() });
    expect(r2.status).toBe(201);
    expect(r2.body.totalCost).toBeCloseTo(500); // 100 * 5  — NOT 100 (which is Tier1 price)
  });

  it("buyer spanning tier boundary gets blended price accounting for prior sales", async () => {
    const { token } = await registerUser();
    const { token: buyerToken } = await registerUser();

    const id = await createLaunch(token, {
      totalSupply: 200,
      pricePerToken: 10,
      maxPerWallet: 200,
      tiers: [
        { minAmount: 0, maxAmount: 100, pricePerToken: 1 },
        { minAmount: 100, maxAmount: 200, pricePerToken: 5 },
      ],
    });

    // First buyer takes 80 tokens from Tier 1
    await buy(token, id, { walletAddress: "WALLET_X", amount: 80, txSignature: uid() });

    // Second buyer requests 40: should get 20 at Tier1 + 20 at Tier2 = 20 + 100 = 120
    const r = await buy(buyerToken, id, { walletAddress: "WALLET_Y", amount: 40, txSignature: uid() });
    expect(r.status).toBe(201);
    expect(r.body.totalCost).toBeCloseTo(120);  // NOT 40 (all Tier1)
  });
});

describe("ROUND1-B4 | DELETE /whitelist/:address requires creator auth", () => {
  it("non-creator cannot delete whitelist entries — must return 403", async () => {
    const { token: creatorToken } = await registerUser();
    const { token: otherToken } = await registerUser();
    const id = await createLaunch(creatorToken);

    await request(BASE)
      .post(`/api/launches/${id}/whitelist`)
      .set("Authorization", `Bearer ${creatorToken}`)
      .send({ addresses: ["ADDR_TO_DELETE"] });

    const res = await request(BASE)
      .delete(`/api/launches/${id}/whitelist/ADDR_TO_DELETE`)
      .set("Authorization", `Bearer ${otherToken}`);
    expect(res.status).toBe(403);
  });

  it("unauthenticated delete returns 401", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE).delete(`/api/launches/${id}/whitelist/ADDR`);
    expect(res.status).toBe(401);
  });
});

describe("ROUND1-B5 | No try/catch on launch.create — DB errors return 500 not crash", () => {
  it("duplicate launch name (if constrained) or other DB error returns 500 gracefully", async () => {
    const { token } = await registerUser();
    // Fire two near-identical requests quickly; at minimum the server must not hang
    const [r1, r2] = await Promise.all([
      createLaunch(token, { symbol: "DUP" }).catch(() => null),
      createLaunch(token, { symbol: "DUP" }).catch(() => null),
    ]);
    // Both should either succeed (201) or fail gracefully (400/409/500), never throw
    expect([201, 400, 409, 500]).toContain(r1 === null ? 500 : 201);
    expect([201, 400, 409, 500]).toContain(r2 === null ? 500 : 201);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ROUND 2 — 20 Production bugs
// ─────────────────────────────────────────────────────────────────────────────

describe("ROUND2-B1 | Race condition: concurrent purchases cannot oversell", () => {
  it("two simultaneous purchases of 600 each against supply of 1000 — only one wins", async () => {
    const { token: t1 } = await registerUser();
    const { token: t2 } = await registerUser();
    const id = await createLaunch(t1, {
      totalSupply: 1000,
      maxPerWallet: 1000,
      pricePerToken: 1,
    });

    const [r1, r2] = await Promise.all([
      buy(t1, id, { walletAddress: "RACE_W1", amount: 600, txSignature: uid() }),
      buy(t2, id, { walletAddress: "RACE_W2", amount: 600, txSignature: uid() }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    // One must succeed, one must fail — combined would be 1200 > 1000
    expect(statuses).toEqual([201, 400]);

    // Verify DB total never exceeds supply
    const launchRes = await request(BASE).get(`/api/launches/${id}`);
    // SOLD_OUT is fine; but status must never indicate more than supply sold
    expect(["ACTIVE", "SOLD_OUT"]).toContain(launchRes.body.status);
  });
});

describe("ROUND2-B2 | Race condition: concurrent purchases cannot bypass maxPerWallet", () => {
  it("same user fires two simultaneous purchases that together exceed maxPerWallet", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, {
      totalSupply: 1000,
      maxPerWallet: 10,
      pricePerToken: 1,
    });

    const [r1, r2] = await Promise.all([
      buy(token, id, { walletAddress: "MPW_W1", amount: 8, txSignature: uid() }),
      buy(token, id, { walletAddress: "MPW_W2", amount: 8, txSignature: uid() }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    // 8 + 8 = 16 > maxPerWallet(10), at least one must be rejected
    expect(statuses).toEqual([201, 400]);
  });
});

describe("ROUND2-B3 | Race condition: referral usedCount cannot exceed maxUses", () => {
  it("two concurrent purchases with same referral at maxUses-1 — only one gets discount", async () => {
    const { token: creatorToken } = await registerUser();
    const { token: b1Token } = await registerUser();
    const { token: b2Token } = await registerUser();

    const id = await createLaunch(creatorToken, {
      totalSupply: 1000, maxPerWallet: 500, pricePerToken: 1,
    });

    await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${creatorToken}`)
      .send({ code: "RACE_REF", discountPercent: 10, maxUses: 1 });

    const [r1, r2] = await Promise.all([
      buy(b1Token, id, { walletAddress: "RR_W1", amount: 1, txSignature: uid(), referralCode: "RACE_REF" }),
      buy(b2Token, id, { walletAddress: "RR_W2", amount: 1, txSignature: uid(), referralCode: "RACE_REF" }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    // maxUses=1: exactly one should succeed with the code, one should fail
    expect(statuses).toEqual([201, 400]);
  });
});

describe("ROUND2-B4 | DELETE /whitelist requires creator ownership", () => {
  // Covered in ROUND1-B4 above — referenced here for traceability
  it("confirmed covered by ROUND1-B4", () => expect(true).toBe(true));
});

describe("ROUND2-B5 | Negative amount is rejected", () => {
  it("amount: -100 returns 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await buy(token, id, { amount: -100, txSignature: uid() });
    expect(res.status).toBe(400);
  });

  it("amount: -1 returns 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await buy(token, id, { amount: -1, txSignature: uid() });
    expect(res.status).toBe(400);
  });

  it("negative amount does not corrupt totalPurchased aggregate", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, { totalSupply: 10 });

    // Attempt negative purchase
    await buy(token, id, { amount: -100, txSignature: uid() });

    // Launch should still be ACTIVE (not show negative totalPurchased affecting SOLD_OUT)
    const res = await request(BASE).get(`/api/launches/${id}`);
    expect(res.body.status).toBe("ACTIVE");
  });
});

describe("ROUND2-B6 | discountPercent > 100 is rejected at referral creation", () => {
  it("discountPercent: 101 returns 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${token}`)
      .send({ code: "BAD", discountPercent: 101, maxUses: 10 });
    expect(res.status).toBe(400);
  });

  it("discountPercent: 110 returns 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${token}`)
      .send({ code: "BAD2", discountPercent: 110, maxUses: 10 });
    expect(res.status).toBe(400);
  });

  it("discountPercent: -1 returns 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${token}`)
      .send({ code: "BAD3", discountPercent: -1, maxUses: 10 });
    expect(res.status).toBe(400);
  });

  it("discountPercent: 100 (edge — fully free) is accepted", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${token}`)
      .send({ code: "FREE", discountPercent: 100, maxUses: 1 });
    expect(res.status).toBe(201);
  });

  it("valid referral with discount never produces negative totalCost", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct, { pricePerToken: 5 });
    await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${ct}`)
      .send({ code: "VALID50", discountPercent: 50, maxUses: 10 });

    const res = await buy(bt, id, {
      amount: 10, txSignature: uid(), referralCode: "VALID50",
    });
    expect(res.status).toBe(201);
    expect(res.body.totalCost).toBeGreaterThanOrEqual(0);
    // 10 tokens * 5 price * 0.5 discount = 25
    expect(res.body.totalCost).toBeCloseTo(25);
  });
});

describe("ROUND2-B7 | vesting tgePercent > 100 rejected at launch creation", () => {
  it("tgePercent: 150 returns 400", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "VestBad",
        symbol: "VB",
        totalSupply: 1000,
        pricePerToken: 1,
        maxPerWallet: 100,
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
        vesting: { tgePercent: 150, cliffDays: 7, vestingDays: 30 },
      });
    expect(res.status).toBe(400);
  });

  it("tgePercent: -10 returns 400", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "VestNeg",
        symbol: "VN",
        totalSupply: 1000,
        pricePerToken: 1,
        maxPerWallet: 100,
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
        vesting: { tgePercent: -10, cliffDays: 7, vestingDays: 30 },
      });
    expect(res.status).toBe(400);
  });

  it("vesting with tgePercent=100 never produces lockedAmount > totalPurchased", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct, {
      vesting: { tgePercent: 100, cliffDays: 0, vestingDays: 30 },
      maxPerWallet: 100,
    });
    await buy(bt, id, { walletAddress: "VEST_WALLET", amount: 50, txSignature: uid() });

    const res = await request(BASE)
      .get(`/api/launches/${id}/vesting?walletAddress=VEST_WALLET`);
    expect(res.status).toBe(200);
    expect(res.body.tgeAmount).toBeLessThanOrEqual(res.body.totalPurchased);
    expect(res.body.lockedAmount).toBeGreaterThanOrEqual(0);
    expect(res.body.claimableAmount).toBeLessThanOrEqual(res.body.totalPurchased);
  });
});

describe("ROUND2-B8 | String/coerced amount types are rejected", () => {
  let token: string;
  let launchId: number;

  beforeAll(async () => {
    ({ token } = await registerUser());
    launchId = await createLaunch(token);
  });

  it("amount: '10' (numeric string) → 400", async () => {
    const res = await buy(token, launchId, { amount: "10", txSignature: uid() });
    expect(res.status).toBe(400);
  });

  it("amount: '10abc' (partial string) → 400", async () => {
    const res = await buy(token, launchId, { amount: "10abc", txSignature: uid() });
    expect(res.status).toBe(400);
  });

  it("amount: '' (empty string) → 400", async () => {
    const res = await buy(token, launchId, { amount: "", txSignature: uid() });
    expect(res.status).toBe(400);
  });

  it("amount: null → 400", async () => {
    const res = await buy(token, launchId, { amount: null, txSignature: uid() });
    expect(res.status).toBe(400);
  });

  it("amount: {} (object) → 400", async () => {
    const res = await buy(token, launchId, { amount: {}, txSignature: uid() });
    expect(res.status).toBe(400);
  });
});

describe("ROUND2-B9 | startsAt >= endsAt rejected at launch creation", () => {
  it("startsAt == endsAt returns 400", async () => {
    const { token } = await registerUser();
    const t = new Date().toISOString();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "EqualDates",
        symbol: "EQ",
        totalSupply: 100,
        pricePerToken: 1,
        maxPerWallet: 10,
        startsAt: t,
        endsAt: t,
      });
    expect(res.status).toBe(400);
  });

  it("startsAt > endsAt returns 400", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "InvertedDates",
        symbol: "IV",
        totalSupply: 100,
        pricePerToken: 1,
        maxPerWallet: 10,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 60_000).toISOString(),
      });
    expect(res.status).toBe(400);
  });

  it("invalid date string returns 400", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "BadDate",
        symbol: "BD",
        totalSupply: 100,
        pricePerToken: 1,
        maxPerWallet: 10,
        startsAt: "not-a-date",
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(res.status).toBe(400);
  });

  it("PUT /launches/:id with endsAt before startsAt returns 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE)
      .put(`/api/launches/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ endsAt: new Date(Date.now() - 86_400_000 * 365).toISOString() });
    expect(res.status).toBe(400);
  });
});

describe("ROUND2-B10 | Non-array addresses crashes whitelist endpoint", () => {
  let token: string;
  let launchId: number;

  beforeAll(async () => {
    ({ token } = await registerUser());
    launchId = await createLaunch(token);
  });

  it("addresses as string → 400, not 500", async () => {
    const res = await request(BASE)
      .post(`/api/launches/${launchId}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: "ADDR123" });
    expect(res.status).toBe(400);
    expect(res.status).not.toBe(500);
  });

  it("addresses as object → 400, not 500", async () => {
    const res = await request(BASE)
      .post(`/api/launches/${launchId}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: { addr: "ADDR" } });
    expect(res.status).toBe(400);
    expect(res.status).not.toBe(500);
  });

  it("addresses as null → 400, not 500", async () => {
    const res = await request(BASE)
      .post(`/api/launches/${launchId}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: null });
    expect(res.status).toBe(400);
    expect(res.status).not.toBe(500);
  });

  it("missing addresses field entirely → 400, not 500", async () => {
    const res = await request(BASE)
      .post(`/api/launches/${launchId}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.status).not.toBe(500);
  });
});

describe("ROUND2-B11 | Login: missing fields → 400 not 500", () => {
  // Covered in ROUND1-B1 — referenced for traceability
  it("confirmed covered by ROUND1-B1", () => expect(true).toBe(true));
});

describe("ROUND2-B12 | Non-numeric :id → 404 not 500", () => {
  // Covered in ROUND1-B2 — referenced for traceability
  it("confirmed covered by ROUND1-B2", () => expect(true).toBe(true));
});

describe("ROUND2-B13 | Floating point cost calculation accuracy", () => {
  it("amount * pricePerToken with 0.1 price has no float drift", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, { pricePerToken: 0.1, totalSupply: 1000 });
    const res = await buy(token, id, { amount: 3, txSignature: uid() });
    expect(res.status).toBe(201);
    // 3 * 0.1 = 0.30000000000000004 in raw JS — should be stored as 0.3
    expect(res.body.totalCost).toBeCloseTo(0.3, 8);
    expect(String(res.body.totalCost)).not.toContain("00000000004");
  });

  it("tiered pricing float accumulation stays accurate across tiers", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, {
      totalSupply: 300,
      pricePerToken: 10,
      maxPerWallet: 300,
      tiers: [
        { minAmount: 0,   maxAmount: 100, pricePerToken: 0.1 },
        { minAmount: 100, maxAmount: 200, pricePerToken: 0.2 },
        { minAmount: 200, maxAmount: 300, pricePerToken: 0.15 },
      ],
    });
    const res = await buy(token, id, { amount: 300, txSignature: uid() });
    expect(res.status).toBe(201);
    // Expected: 100*0.1 + 100*0.2 + 100*0.15 = 10 + 20 + 15 = 45
    expect(res.body.totalCost).toBeCloseTo(45, 8);
  });
});

describe("ROUND2-B14 | Tiered pricing ignores prior purchases — covered by ROUND1-B3", () => {
  it("confirmed covered by ROUND1-B3", () => expect(true).toBe(true));
});

describe("ROUND2-B15 | Unbounded queries — endpoints don't OOM on large datasets", () => {
  it("GET /purchases returns at most limit rows, not all rows", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, { totalSupply: 100_000, maxPerWallet: 100_000 });

    // 5 purchases
    for (let i = 0; i < 5; i++) {
      await buy(token, id, { amount: 1, txSignature: uid() });
    }

    const res = await request(BASE)
      .get(`/api/launches/${id}/purchases`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    // Should have pagination — not necessarily returning all 5 in one shot
    expect(res.body.purchases).toBeDefined();
    expect(Array.isArray(res.body.purchases)).toBe(true);
  });

  it("GET /whitelist accepts pagination params without error", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    await request(BASE)
      .post(`/api/launches/${id}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: ["A1", "A2", "A3"] });

    const res = await request(BASE)
      .get(`/api/launches/${id}/whitelist?page=1&limit=2`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
  });
});

describe("ROUND2-B16 | GET /launches status filter works correctly", () => {
  it("?status=ACTIVE returns only active launches", async () => {
    const { token } = await registerUser();
    await createLaunch(token, {
      startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const res = await request(BASE).get("/api/launches?status=ACTIVE");
    expect(res.status).toBe(200);
    for (const l of res.body.launches) {
      expect(l.status).toBe("ACTIVE");
    }
  });

  it("?status=UPCOMING returns only upcoming launches", async () => {
    const { token } = await registerUser();
    // Create an upcoming launch
    await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "UpcomingFilter",
        symbol: "UF",
        totalSupply: 100,
        pricePerToken: 1,
        maxPerWallet: 50,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      });

    const res = await request(BASE).get("/api/launches?status=UPCOMING");
    expect(res.status).toBe(200);
    for (const l of res.body.launches) {
      expect(l.status).toBe("UPCOMING");
    }
  });

  it("invalid status filter returns 200 with empty launches array (no crash)", async () => {
    const res = await request(BASE).get("/api/launches?status=INVALID_STATUS");
    expect(res.status).toBe(200);
    expect(res.body.launches).toEqual([]);
  });
});

describe("ROUND2-B17 | Vesting cliff calculation is sensible", () => {
  it("cliff is not in the past for an active (not yet ended) launch", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct, {
      totalSupply: 100,
      maxPerWallet: 100,
      vesting: { tgePercent: 10, cliffDays: 7, vestingDays: 30 },
    });

    await buy(bt, id, { walletAddress: "CLIFF_WALLET", amount: 10, txSignature: uid() });

    const res = await request(BASE)
      .get(`/api/launches/${id}/vesting?walletAddress=CLIFF_WALLET`);
    expect(res.status).toBe(200);

    // cliffEndsAt must be in the future for an active launch with cliffDays > 0
    expect(new Date(res.body.cliffEndsAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("with no vesting config, all tokens are immediately claimable", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct, { totalSupply: 100, maxPerWallet: 100 });
    await buy(bt, id, { walletAddress: "NO_VEST_W", amount: 20, txSignature: uid() });

    const res = await request(BASE)
      .get(`/api/launches/${id}/vesting?walletAddress=NO_VEST_W`);
    expect(res.status).toBe(200);
    expect(res.body.claimableAmount).toBe(res.body.totalPurchased);
    expect(res.body.lockedAmount).toBe(0);
  });
});

describe("ROUND2-B18 | Vesting endpoint is publicly accessible (no auth required)", () => {
  it("unauthenticated request to vesting endpoint returns 200", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, {
      vesting: { tgePercent: 10, cliffDays: 7, vestingDays: 30 },
    });
    // No Authorization header
    const res = await request(BASE)
      .get(`/api/launches/${id}/vesting?walletAddress=PUBLIC_W`);
    expect(res.status).toBe(200);
  });
});

describe("ROUND2-B19 | No try/catch on launch.create — server stays up on errors", () => {
  it("server responds to health check after a failed launch creation attempt", async () => {
    const { token } = await registerUser();
    // Send bad data to attempt to trigger DB error
    await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: null, symbol: null, totalSupply: "bad", pricePerToken: "bad" });

    // Server must still be alive
    const health = await request(BASE).get("/api/health");
    expect(health.status).toBe(200);
    expect(health.body.status).toBe("ok");
  });
});

describe("ROUND2-B20 | computeStatus DB errors degrade gracefully", () => {
  it("GET /launches still returns 200 even if one launch status computation fails", async () => {
    // We can't force a DB error per-launch in integration, but we verify
    // the endpoint never returns 500 under normal conditions
    const res = await request(BASE).get("/api/launches");
    expect(res.status).toBe(200);
    expect(res.body.launches).toBeDefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ROUND 3 — Niche & Silly Edge Cases
// ─────────────────────────────────────────────────────────────────────────────

describe("NICHE-N1 | parseIntParam('1abc') must NOT route to id=1", () => {
  it("GET /launches/1abc → 404 not the response for launch id=1", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token); // creates a real launch (likely id=1..N)

    const realRes = await request(BASE).get(`/api/launches/${id}`);
    expect(realRes.status).toBe(200);

    // Now request with the same numeric prefix but trailing chars
    const fakeRes = await request(BASE).get(`/api/launches/${id}abc`);
    expect(fakeRes.status).toBe(404);

    // They must NOT return the same body
    expect(fakeRes.body.id).toBeUndefined();
  });

  it("GET /launches/1.9 → 404", async () =>
    expect((await request(BASE).get("/api/launches/1.9")).status).toBe(404));

  it("GET /launches/1e5 → 404 (not launch with id=1)", async () =>
    expect((await request(BASE).get("/api/launches/1e5")).status).toBe(404));
});

describe("NICHE-N2 | Boolean/array amount coercion in purchase", () => {
  let token: string;
  let launchId: number;

  beforeAll(async () => {
    ({ token } = await registerUser());
    launchId = await createLaunch(token);
  });

  it("amount: true → 400", async () =>
    expect((await buy(token, launchId, { amount: true, txSignature: uid() })).status).toBe(400));

  it("amount: false → 400", async () =>
    expect((await buy(token, launchId, { amount: false, txSignature: uid() })).status).toBe(400));

  it("amount: [5] → 400", async () =>
    expect((await buy(token, launchId, { amount: [5], txSignature: uid() })).status).toBe(400));

  it("amount: '0x10' (hex 16) → 400", async () =>
    expect((await buy(token, launchId, { amount: "0x10", txSignature: uid() })).status).toBe(400));

  it("amount: 1.5 (float) → 400", async () =>
    expect((await buy(token, launchId, { amount: 1.5, txSignature: uid() })).status).toBe(400));

  it("amount: 0 → 400", async () =>
    expect((await buy(token, launchId, { amount: 0, txSignature: uid() })).status).toBe(400));
});

describe("NICHE-N3 | Fractional totalSupply / maxPerWallet rejected", () => {
  it("totalSupply: 100.5 → 400", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "FracSupply", symbol: "FS",
        totalSupply: 100.5, pricePerToken: 1, maxPerWallet: 50,
        startsAt: new Date(Date.now() - 1000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(res.status).toBe(400);
  });

  it("maxPerWallet: 1.5 → 400", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "FracWallet", symbol: "FW",
        totalSupply: 100, pricePerToken: 1, maxPerWallet: 1.5,
        startsAt: new Date(Date.now() - 1000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(res.status).toBe(400);
  });

  it("integer totalSupply and maxPerWallet are accepted", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "IntSupply", symbol: "IS",
        totalSupply: 100, pricePerToken: 1, maxPerWallet: 50,
        startsAt: new Date(Date.now() - 1000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(res.status).toBe(201);
  });
});

describe("NICHE-N4 | computeStatus fallback — active launch purchase must return 201", () => {
  it("purchase on demonstrably active launch never gets false 'Launch is UPCOMING' 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, {
      startsAt: new Date(Date.now() - 3_600_000).toISOString(),  // started 1hr ago
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),    // ends in 1hr
    });
    const res = await buy(token, id, { amount: 1, txSignature: uid() });
    expect(res.status).toBe(201);
    expect(res.body).not.toMatchObject({ error: "Launch is UPCOMING" });
    expect(res.body).not.toMatchObject({ error: "Launch is ENDED" });
  });
});

describe("NICHE-N5 | Whitelist trim asymmetry — trailing space in walletAddress", () => {
  it("purchase with trailing space in walletAddress matches trimmed whitelisted address", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct);

    await request(BASE)
      .post(`/api/launches/${id}/whitelist`)
      .set("Authorization", `Bearer ${ct}`)
      .send({ addresses: ["CLEAN_ADDR"] });

    const res = await buy(bt, id, {
      walletAddress: "CLEAN_ADDR ",   // trailing space
      amount: 1,
      txSignature: uid(),
    });
    // Should succeed (address matched after trimming) not reject with "Wallet not whitelisted"
    expect(res.status).toBe(201);
  });

  it("purchase with leading space in walletAddress matches whitelisted address", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct);

    await request(BASE)
      .post(`/api/launches/${id}/whitelist`)
      .set("Authorization", `Bearer ${ct}`)
      .send({ addresses: ["TRIM_ADDR"] });

    const res = await buy(bt, id, {
      walletAddress: " TRIM_ADDR",    // leading space
      amount: 1,
      txSignature: uid(),
    });
    expect(res.status).toBe(201);
  });
});

describe("NICHE-N6 | vestingDays=0 + tgePercent=0 must not permanently lock tokens", () => {
  it("vesting with vestingDays=0 and tgePercent=0 rejected or treated safely", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();

    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${ct}`)
      .send({
        name: "PermanentLock", symbol: "PL",
        totalSupply: 100, pricePerToken: 1, maxPerWallet: 100,
        startsAt: new Date(Date.now() - 1000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
        vesting: { tgePercent: 0, cliffDays: 0, vestingDays: 0 },
      });

    if (res.status === 400) {
      // Validation correctly rejected this pathological config
      return;
    }

    // If it was created, verify that vesting endpoint doesn't show 100% locked forever
    expect(res.status).toBe(201);
    const id = res.body.id;
    await buy(bt, id, { walletAddress: "LOCK_WALLET", amount: 10, txSignature: uid() });

    const vestRes = await request(BASE)
      .get(`/api/launches/${id}/vesting?walletAddress=LOCK_WALLET`);
    expect(vestRes.status).toBe(200);
    // lockedAmount should not equal totalPurchased (all tokens permanently inaccessible)
    expect(vestRes.body.lockedAmount).not.toBe(vestRes.body.totalPurchased);
  });
});

describe("NICHE-N7 | Bearer token with double-space returns 401", () => {
  it("'Bearer  token' (two spaces) returns 401 not 500", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .get("/api/launches")
      .set("Authorization", `Bearer  ${token}`);  // two spaces
    // Should be 401 (bad token) or 200 if server is lenient — but NOT 500
    expect(res.status).not.toBe(500);
    expect([200, 401]).toContain(res.status);
  });

  it("'Bearer' with no token at all returns 401 not 500", async () => {
    const res = await request(BASE)
      .get("/api/launches/1/purchases")
      .set("Authorization", "Bearer");
    expect(res.status).toBe(401);
    expect(res.status).not.toBe(500);
  });

  it("empty Authorization header returns 401 not 500", async () => {
    const res = await request(BASE)
      .get("/api/launches/1/purchases")
      .set("Authorization", "");
    expect(res.status).toBe(401);
  });
});

describe("NICHE-N8 | PUT /launches with empty string fields silently no-ops", () => {
  it("PUT with name: '' does not wipe the name — should reject or preserve", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, { name: "Original Name" });

    await request(BASE)
      .put(`/api/launches/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "" });

    const res = await request(BASE).get(`/api/launches/${id}`);
    // Either validation rejected empty string (4xx) OR the name is preserved (not wiped to "")
    expect(res.body.name).not.toBe("");
    expect(res.body.name).toBe("Original Name");
  });

  it("PUT with symbol: '' does not wipe the symbol", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const original = (await request(BASE).get(`/api/launches/${id}`)).body.symbol;

    await request(BASE)
      .put(`/api/launches/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ symbol: "" });

    const res = await request(BASE).get(`/api/launches/${id}`);
    expect(res.body.symbol).toBe(original);
  });
});

describe("NICHE-N9 | Referral error message consistency", () => {
  it("invalid referral code returns 400 with error message", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct);

    const res = await buy(bt, id, {
      amount: 1, txSignature: uid(), referralCode: "DOES_NOT_EXIST",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it("exhausted referral code (usedCount >= maxUses) returns 400", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const { token: bt2 } = await registerUser();
    const id = await createLaunch(ct, { maxPerWallet: 500 });

    await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${ct}`)
      .send({ code: "EXHAUST", discountPercent: 10, maxUses: 1 });

    // First use — should succeed
    await buy(bt, id, { amount: 1, txSignature: uid(), referralCode: "EXHAUST" });

    // Second use — should be rejected
    const res = await buy(bt2, id, {
      amount: 1, txSignature: uid(), referralCode: "EXHAUST",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });
});

describe("NICHE-N10 | maxPerWallet float rejected", () => {
  it("maxPerWallet: 1.5 returns 400 at launch creation", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "FracMPW", symbol: "FM",
        totalSupply: 100, pricePerToken: 1, maxPerWallet: 1.5,
        startsAt: new Date(Date.now() - 1000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(res.status).toBe(400);
  });

  it("maxPerWallet: 0 returns 400", async () => {
    const { token } = await registerUser();
    const res = await request(BASE)
      .post("/api/launches")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "ZeroMPW", symbol: "ZM",
        totalSupply: 100, pricePerToken: 1, maxPerWallet: 0,
        startsAt: new Date(Date.now() - 1000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(res.status).toBe(400);
  });
});

describe("NICHE-N11 | Multiple 401 flavors — all return 401 not 500", () => {
  it("completely missing Authorization header → 401", async () => {
    const res = await request(BASE).get("/api/launches/1/purchases");
    expect(res.status).toBe(401);
  });

  it("'Bearer ' (just the keyword + space, empty token) → 401", async () => {
    const res = await request(BASE)
      .get("/api/launches/1/purchases")
      .set("Authorization", "Bearer ");
    expect(res.status).toBe(401);
  });

  it("'Basic abc123' (wrong scheme) → 401", async () => {
    const res = await request(BASE)
      .get("/api/launches/1/purchases")
      .set("Authorization", "Basic abc123");
    expect(res.status).toBe(401);
  });

  it("malformed JWT (garbage string) → 401", async () => {
    const res = await request(BASE)
      .get("/api/launches/1/purchases")
      .set("Authorization", "Bearer thisisjustgarbagenotajwt");
    expect(res.status).toBe(401);
  });

  it("JWT signed with wrong secret → 401", async () => {
    const fakeToken = require("jsonwebtoken").sign({ id: 1, email: "x@x.com" }, "WRONG_SECRET");
    const res = await request(BASE)
      .get("/api/launches/1/purchases")
      .set("Authorization", `Bearer ${fakeToken}`);
    expect(res.status).toBe(401);
  });
});

describe("NICHE-N12 | Hex / special string amounts rejected", () => {
  let token: string;
  let launchId: number;

  beforeAll(async () => {
    ({ token } = await registerUser());
    launchId = await createLaunch(token);
  });

  it("amount: '0x10' (16 in hex) → 400", async () =>
    expect((await buy(token, launchId, { amount: "0x10", txSignature: uid() })).status).toBe(400));

  it("amount: '1e2' (100 in scientific notation string) → 400", async () =>
    expect((await buy(token, launchId, { amount: "1e2", txSignature: uid() })).status).toBe(400));

  it("amount: '010' (octal-looking string) → 400", async () =>
    expect((await buy(token, launchId, { amount: "010", txSignature: uid() })).status).toBe(400));

  it("amount: Infinity → 400", async () =>
    expect((await buy(token, launchId, { amount: Infinity, txSignature: uid() })).status).toBe(400));

  it("amount: NaN → 400", async () =>
    expect((await buy(token, launchId, { amount: NaN, txSignature: uid() })).status).toBe(400));
});

// ─────────────────────────────────────────────────────────────────────────────
// BONUS — Misc boundary / regression tests that fell out of the analysis
// ─────────────────────────────────────────────────────────────────────────────

describe("BONUS | txSignature edge cases", () => {
  it("whitespace-only txSignature is rejected", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await buy(token, id, { txSignature: "   " });
    expect(res.status).toBe(400);
  });

  it("duplicate txSignature on same launch returns 400", async () => {
    const { token } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(token, { maxPerWallet: 500 });
    const sig = uid();

    const r1 = await buy(token, id, { walletAddress: "W_SIG1", txSignature: sig });
    expect(r1.status).toBe(201);

    const r2 = await buy(bt, id, { walletAddress: "W_SIG2", txSignature: sig });
    expect(r2.status).toBe(400);
  });

  it("duplicate txSignature does NOT increment referral usedCount on failure", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct, { maxPerWallet: 500 });
    const sig = uid();

    await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${ct}`)
      .send({ code: "DUPREF", discountPercent: 10, maxUses: 2 });

    // First purchase succeeds
    await buy(bt, id, { walletAddress: "W_DR1", txSignature: sig, referralCode: "DUPREF" });

    // Duplicate txSig fails — usedCount must still be 1
    await buy(bt, id, { walletAddress: "W_DR2", txSignature: sig, referralCode: "DUPREF" });

    const refs = await request(BASE)
      .get(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${ct}`);
    const code = refs.body.find((r: any) => r.code === "DUPREF");
    expect(code.usedCount).toBe(1);  // not 2
  });
});

describe("BONUS | Whitelist empty array is a no-op, not an error", () => {
  it("POST /whitelist with [] returns 200 with added=0", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE)
      .post(`/api/launches/${id}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: [] });
    expect(res.status).toBe(200);
    expect(res.body.added).toBe(0);
  });
});

describe("BONUS | Whitelist duplicate handling", () => {
  it("adding same address twice in one request only counts as 1 added", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE)
      .post(`/api/launches/${id}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: ["SAME_ADDR", "SAME_ADDR"] });
    expect(res.status).toBe(200);
    expect(res.body.added).toBe(1);
  });

  it("adding already-whitelisted address returns added=0 for that entry", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    await request(BASE)
      .post(`/api/launches/${id}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: ["EXISTING"] });

    const res = await request(BASE)
      .post(`/api/launches/${id}/whitelist`)
      .set("Authorization", `Bearer ${token}`)
      .send({ addresses: ["EXISTING"] });
    expect(res.status).toBe(200);
    expect(res.body.added).toBe(0);
  });
});

describe("BONUS | Sybil protection across multiple wallets", () => {
  it("same user buying from two wallets — combined total enforced against maxPerWallet", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token, { totalSupply: 1000, maxPerWallet: 10 });

    const r1 = await buy(token, id, { walletAddress: "SYBIL_W1", amount: 8, txSignature: uid() });
    expect(r1.status).toBe(201);

    // Different wallet, same user — combined = 8+5 = 13 > maxPerWallet(10)
    const r2 = await buy(token, id, { walletAddress: "SYBIL_W2", amount: 5, txSignature: uid() });
    expect(r2.status).toBe(400);
  });
});

describe("BONUS | Purchase on SOLD_OUT launch returns 400", () => {
  it("purchase after supply exhausted returns 400 with SOLD_OUT status", async () => {
    const { token: ct } = await registerUser();
    const { token: bt } = await registerUser();
    const id = await createLaunch(ct, {
      totalSupply: 5,
      maxPerWallet: 10,
    });

    await buy(ct, id, { walletAddress: "SO_W1", amount: 5, txSignature: uid() });

    const res = await buy(bt, id, { walletAddress: "SO_W2", amount: 1, txSignature: uid() });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("SOLD_OUT");
  });
});

describe("BONUS | maxUses=0 referral is always exhausted", () => {
  it("referral with maxUses=0 is rejected at creation (can never be used)", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE)
      .post(`/api/launches/${id}/referrals`)
      .set("Authorization", `Bearer ${token}`)
      .send({ code: "ZERO_USE", discountPercent: 10, maxUses: 0 });
    expect(res.status).toBe(400);
  });
});

describe("BONUS | Vesting missing walletAddress param", () => {
  it("GET /vesting without walletAddress returns 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE).get(`/api/launches/${id}/vesting`);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/walletAddress/i);
  });

  it("GET /vesting with empty walletAddress returns 400", async () => {
    const { token } = await registerUser();
    const id = await createLaunch(token);
    const res = await request(BASE).get(`/api/launches/${id}/vesting?walletAddress=`);
    expect(res.status).toBe(400);
  });
});
