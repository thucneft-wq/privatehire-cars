// Login sessions: a signed JWT ({ sub, kind, sid }) stored in an httpOnly cookie.
// Staff and customers use separate cookies, so one kind of session can never act as the other.
import { randomUUID } from "node:crypto";
import type { CookieOptions, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config.js";

export type SessionKind = "staff" | "customer";

export const SESSION_COOKIE: Record<SessionKind, string> = {
  staff: "phc_staff",
  customer: "phc_customer",
};

interface SessionPayload {
  kind: SessionKind;
  sub: string;
  iat: number;
  sid?: string;
}

const sessionKeys = new WeakMap<Date, string>();

/**
 * Returns the unique per-login session key bound to a request's issuedAt Date,
 * falling back to epoch milliseconds for synthetic unit-test Dates.
 */
export function getSessionKey(issuedAt: Date): string {
  return sessionKeys.get(issuedAt) ?? String(issuedAt.getTime());
}

const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  // Local dev runs on http://localhost (not Secure). Deployed behind HTTPS: COOKIE_SECURE=true (.env.prod).
  secure: process.env.COOKIE_SECURE === "true",
});

export function startSession(res: Response, kind: SessionKind, id: number): Date {
  const token = jwt.sign({ kind, sid: randomUUID() }, config.jwtSecret, {
    subject: String(id),
    expiresIn: Math.round(config.sessionHours * 3600),
  });
  res.cookie(SESSION_COOKIE[kind], token, { ...cookieOptions(), maxAge: config.sessionHours * 3_600_000 });
  return new Date();
}

export function endSession(res: Response, kind: SessionKind): void {
  res.clearCookie(SESSION_COOKIE[kind], cookieOptions());
}

// Returns the signed-in account id for this kind of session, or null when missing/invalid/expired.
export function readSession(req: Request, kind: SessionKind): { id: number; issuedAt: Date } | null {
  const token: unknown = req.cookies?.[SESSION_COOKIE[kind]];
  if (typeof token !== "string" || !token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] }) as Partial<SessionPayload>;
    const id = Number(payload.sub);
    if (payload.kind !== kind || !Number.isInteger(id) || id <= 0 || typeof payload.iat !== "number") return null;
    const issuedAt = new Date(payload.iat * 1000);
    if (typeof payload.sid === "string" && payload.sid) {
      sessionKeys.set(issuedAt, payload.sid);
    }
    return { id, issuedAt };
  } catch {
    return null;
  }
}
