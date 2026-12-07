import { Router } from "express";
import { asyncHandler } from "../http/asyncHandler";
import { HttpError } from "../http/errors";
import { adminFromToken, loginAdmin, logoutAdmin, readBearerToken } from "../services/adminAuth";

const router = Router();

router.post(
  "/login",
  asyncHandler(async (req, res) => {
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
