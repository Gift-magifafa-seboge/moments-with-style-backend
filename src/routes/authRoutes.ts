import { Router } from "express";
import { asyncHandler } from "../http/asyncHandler";
import { HttpError } from "../http/errors";
import { rateLimit } from "../middleware/rateLimit";
import {
  adminFromToken,
  ensureAuthSchema,
  loginAdmin,
  logoutAdmin,
  readBearerToken,
} from "../services/adminAuth";

const router = Router();

router.post(
  "/login",
  rateLimit({
    name: "auth-login",
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: "Too many sign-in attempts. Please wait a few minutes and try again.",
  }),
  asyncHandler(async (req, res) => {
    // Seed admin if the table was emptied (redeploy alone does not seed).
    await ensureAuthSchema();
    const email = typeof req.body?.email === "string" ? req.body.email : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    res.json(await loginAdmin(email, password));
  }),
);

router.get(
  "/me",
  asyncHandler(async (req, res) => {
    const admin = await adminFromToken(readBearerToken(req.header("authorization")));
    if (!admin) throw new HttpError(401, "Sign in required");
    res.json({ user: admin });
  }),
);

router.post(
  "/logout",
  asyncHandler(async (req, res) => {
    await logoutAdmin(readBearerToken(req.header("authorization")));
    res.json({ ok: true });
  }),
);

export default router;
