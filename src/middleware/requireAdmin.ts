import type { NextFunction, Request, Response } from "express";
import { adminFromToken, readBearerToken } from "../services/adminAuth";

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const admin = await adminFromToken(readBearerToken(req.header("authorization")));
    if (!admin) {
      res.status(401).json({ message: "Sign in required" });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
}
