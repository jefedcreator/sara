import { z } from "zod";

const name = z.string().trim().min(1).max(100);

export const paymentSetupSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("start"),
      entity: z.enum(["individual", "company"]),
      displayName: name,
      firstName: name,
      lastName: name,
      email: z.string().email(),
    })
    .strict(),
  z.object({ action: z.literal("resume") }).strict(),
  z.object({ action: z.literal("refresh") }).strict(),
  z.object({ action: z.literal("dashboard") }).strict(),
]);

export type SetupBody = z.output<typeof paymentSetupSchema>;
export type SetupInput = Extract<SetupBody, { action: "start" }>;
