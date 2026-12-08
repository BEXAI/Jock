"use client";
// Better Auth browser client. Talks to /api/auth/* (the Better Auth route handler).
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();
