import type { User, Session, Business } from "@prisma/client";
import { type NextRequest } from "next/server";
import type z from "zod";

export type MiddlewareResponse = {
  message: string;
  statusCode: number;
  next: boolean;
  redirect?: string;
};

export type MiddlewareFunction<B = null, P = null, Q = null> = ((
  req: AuthRequest<B, P, Q>,
) => Promise<MiddlewareResponse>) & { needsParsedBody?: true };

export type AuthenticatedUser = User & {
  business: Business | null;
  session: Session;
};

export interface AuthRequest<B = null, P = null, Q = null> extends NextRequest {
  parsedBody?: unknown;
  parsedParams?: Record<string, string>;
  parsedQuery?: Record<string, string>;
  query?: Q;
  params?: P;
  files?: Record<string, File>;
  /** The parsed multipart body, kept whole so routes can read repeated fields. */
  rawFormData?: FormData;
  validatedData?: B;
  user: AuthenticatedUser | null;
}

export interface ValidationResult {
  message?: string;
  statusCode: number;
  next: boolean;
  validatedData?: unknown;
  errors?: z.ZodError;
}
