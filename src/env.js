import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  /**
   * Specify your server-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars.
   */
  server: {
    AUTH_SECRET:
      process.env.NODE_ENV === "production"
        ? z.string().trim()
        : z.string().trim().optional(),
    // Fallbacks for the public origin when NEXT_PUBLIC_APP_URL is unset (see utils/url.ts).
    AUTH_URL: z.string().trim().url().optional(),
    NEXTAUTH_URL: z.string().trim().url().optional(),
    AUTH_DISCORD_ID: z.string().trim().optional(),
    AUTH_DISCORD_SECRET: z.string().trim().optional(),
    AUTH_GOOGLE_ID: z.string().trim().optional(),
    AUTH_GOOGLE_SECRET: z.string().trim().optional(),
    AUTH_FACEBOOK_ID: z.string().trim().optional(),
    AUTH_FACEBOOK_SECRET: z.string().trim().optional(),
    AUTH_INSTAGRAM_ID: z.string().trim().optional(),
    AUTH_INSTAGRAM_SECRET: z.string().trim().optional(),
    CLIENT_ID: z.string().trim().optional(),
    CLIENT_SECRET: z.string().trim().optional(),
    CLOUDINARY_API_KEY: z.string().trim(),
    CLOUDINARY_API_SECRET: z.string().trim(),
    CLOUDINARY_CLOUD_NAME: z.string().trim(),
    DATABASE_URL: z.string().trim().url(),
    DIRECT_URL: z.string().trim().url().optional(),
    FACEBOOK_CLIENT_ID: z.string().trim().optional(),
    FACEBOOK_CLIENT_SECRET: z.string().trim().optional(),
    INSTAGRAM_CLIENT_ID: z.string().trim().optional(),
    INSTAGRAM_CLIENT_SECRET: z.string().trim().optional(),
    CONFIGURATION_ID: z.string().trim().optional(),
    MONO_SECRET_KEY: z.string().trim().optional(),
    PAYSTACK_SECRET_KEY: z.string().trim().optional(),
    PAYSTACK_PUBLIC_KEY: z.string().trim().optional(),
    PAYSTACK_WEBHOOK_SECRET: z.string().trim().optional(),
    PAYSTACK_API_URL: z.string().trim().url().optional(),
    BACHS_ENV: z.enum(["sandbox", "live"]).default("sandbox"),
    BACHS_CHECKOUT_MODE: z.enum(["off", "pilot", "all"]).default("off"),
    BACHS_API_KEY: z.string().trim().optional(),
    BACHS_WEBHOOK_SECRET: z.string().trim().optional(),
    BACHS_PLATFORM_FEE_BPS: z
      .string()
      .trim()
      .regex(/^\d+$/, "BACHS_PLATFORM_FEE_BPS must be an integer between 0 and 9999")
      .refine((value) => {
        const parsed = Number.parseInt(value, 10);
        return Number.isSafeInteger(parsed) && parsed >= 0 && parsed < 10000;
      }, "BACHS_PLATFORM_FEE_BPS must be an integer between 0 and 9999")
      .optional(),
    MONO_CLIENT_ID: z.string().trim().optional(),
    MONO_REDIRECT_URL: z.string().trim().url().optional(),
    ATLAS_API_URL: z.string().trim().url().optional(),
    RESEND_API_KEY: z.string().trim().optional(),
    // "Sara <hello@your-domain>", on a domain verified in Resend.
    EMAIL_FROM: z.string().trim().optional(),
    CRON_SECRET: z.string().trim().optional(),
    // Bearer token for /api/admin. Unset means the admin API is off and every
    // /api/admin request answers 404.
    ADMIN_API_TOKEN: z.string().optional(),
    // The admin dashboard's origin, which /api/admin allows through CORS.
    ADMIN_ORIGIN: z.string().url().optional(),
    // Google Analytics for /api/admin/analytics. Optional: the kit validates
    // them at request time, so a typo can't stop the site booting.
    GA_PROPERTY_ID: z.string().optional(),
    GA_SERVICE_ACCOUNT_B64: z.string().optional(),
    GSC_SITE_URL: z.string().optional(),
    GSC_SERVICE_ACCOUNT_B64: z.string().optional(),
    GA_ENQUIRY_EVENT: z.string().optional(),
    WHATSAPP_VERIFY_TOKEN: z.string().trim().optional(),
    WHATSAPP_PHONE_NUMBER_ID: z.string().trim().optional(),
    WHATSAPP_TOKEN: z.string().trim().optional(),
    // Approved utility template (one body parameter) for owner alerts once the
    // 24-hour window is closed; without it those alerts are dropped.
    WHATSAPP_ALERT_TEMPLATE: z.string().trim().optional(),
    WHATSAPP_ALERT_TEMPLATE_LANGUAGE: z.string().trim().default("en"),
    META_APP_SECRET: z.string().trim().optional(),
    INSTAGRAM_VERIFY_TOKEN: z.string().trim().optional(),
    INSTAGRAM_IG_ID: z.string().trim().optional(),
    INSTAGRAM_PAGE_TOKEN: z.string().trim().optional(),
    // Sara's plain-English assistant. The key is optional so a deployment
    // without OpenAI still serves the numbered menu.
    OPENAI_API_KEY: z.string().trim().optional(),
    OPENAI_ASSISTANT_MODEL: z
      .string()
      .trim()
      .min(1)
      .default("gpt-5.4-mini"),
    OPENAI_TRANSCRIBE_MODEL: z
      .string()
      .trim()
      .min(1)
      .default("whisper-1"),
    ASSISTANT_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    ASSISTANT_DAILY_LIMIT: z.coerce
      .number()
      .int()
      .positive()
      .default(100),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
  },

  /**
   * Specify your client-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars. To expose them to the client, prefix them with
   * `NEXT_PUBLIC_`.
   */
  client: {
    // NEXT_PUBLIC_CLIENTVAR: z.string(),
    NEXT_PUBLIC_MONO_PUBLIC_KEY: z.string().trim().optional(),
    NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY: z.string().trim().optional(),
    // The public origin (e.g. https://app.sara.ng): OAuth redirect URIs, booking links, emails.
    NEXT_PUBLIC_APP_URL: z.string().trim().url().optional(),
    // Sara's public WhatsApp number in international format without "+" (e.g. 2348012345678). Powers the landing "Start on WhatsApp" links.
    NEXT_PUBLIC_SARA_WHATSAPP_NUMBER: z
      .string()
      .trim()
      .transform((val) => val.replace(/\D/g, ""))
      .pipe(z.string().regex(/^\d{8,15}$/))
      .optional(),
  },

  /**
   * You can't destruct `process.env` as a regular object in the Next.js edge runtimes (e.g.
   * middlewares) or client-side so we need to destruct manually.
   */
  runtimeEnv: {
    AUTH_SECRET: process.env.AUTH_SECRET,
    AUTH_URL: process.env.AUTH_URL,
    NEXTAUTH_URL: process.env.NEXTAUTH_URL,
    AUTH_DISCORD_ID: process.env.AUTH_DISCORD_ID,
    AUTH_DISCORD_SECRET: process.env.AUTH_DISCORD_SECRET,
    AUTH_GOOGLE_ID: process.env.AUTH_GOOGLE_ID,
    AUTH_GOOGLE_SECRET: process.env.AUTH_GOOGLE_SECRET,
    AUTH_FACEBOOK_ID: process.env.AUTH_FACEBOOK_ID,
    AUTH_FACEBOOK_SECRET: process.env.AUTH_FACEBOOK_SECRET,
    AUTH_INSTAGRAM_ID: process.env.AUTH_INSTAGRAM_ID,
    AUTH_INSTAGRAM_SECRET: process.env.AUTH_INSTAGRAM_SECRET,
    CLIENT_ID: process.env.CLIENT_ID,
    CLIENT_SECRET: process.env.CLIENT_SECRET,
    CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
    CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
    DATABASE_URL: process.env.DATABASE_URL,
    DIRECT_URL: process.env.DIRECT_URL,
    FACEBOOK_CLIENT_ID: process.env.FACEBOOK_CLIENT_ID,
    FACEBOOK_CLIENT_SECRET: process.env.FACEBOOK_CLIENT_SECRET,
    INSTAGRAM_CLIENT_ID: process.env.INSTAGRAM_CLIENT_ID,
    INSTAGRAM_CLIENT_SECRET: process.env.INSTAGRAM_CLIENT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    CONFIGURATION_ID: process.env.CONFIGURATION_ID,
    MONO_SECRET_KEY: process.env.MONO_SECRET_KEY,
    PAYSTACK_SECRET_KEY: process.env.PAYSTACK_SECRET_KEY,
    PAYSTACK_PUBLIC_KEY: process.env.PAYSTACK_PUBLIC_KEY,
    NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY:
      process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY ||
      process.env.PAYSTACK_PUBLIC_KEY,
    PAYSTACK_WEBHOOK_SECRET: process.env.PAYSTACK_WEBHOOK_SECRET,
    PAYSTACK_API_URL: process.env.PAYSTACK_API_URL,
    BACHS_ENV: process.env.BACHS_ENV,
    BACHS_CHECKOUT_MODE: process.env.BACHS_CHECKOUT_MODE,
    BACHS_API_KEY: process.env.BACHS_API_KEY,
    BACHS_WEBHOOK_SECRET: process.env.BACHS_WEBHOOK_SECRET,
    BACHS_PLATFORM_FEE_BPS: process.env.BACHS_PLATFORM_FEE_BPS,
    MONO_CLIENT_ID: process.env.MONO_CLIENT_ID,
    MONO_REDIRECT_URL: process.env.MONO_REDIRECT_URL,
    NEXT_PUBLIC_MONO_PUBLIC_KEY: process.env.NEXT_PUBLIC_MONO_PUBLIC_KEY,
    ATLAS_API_URL: process.env.ATLAS_API_URL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    CRON_SECRET: process.env.CRON_SECRET,
    ADMIN_API_TOKEN: process.env.ADMIN_API_TOKEN,
    ADMIN_ORIGIN: process.env.ADMIN_ORIGIN,
    GA_PROPERTY_ID: process.env.GA_PROPERTY_ID,
    GA_SERVICE_ACCOUNT_B64: process.env.GA_SERVICE_ACCOUNT_B64,
    GSC_SITE_URL: process.env.GSC_SITE_URL,
    GSC_SERVICE_ACCOUNT_B64: process.env.GSC_SERVICE_ACCOUNT_B64,
    GA_ENQUIRY_EVENT: process.env.GA_ENQUIRY_EVENT,
    WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
    WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
    WHATSAPP_TOKEN: process.env.WHATSAPP_TOKEN,
    WHATSAPP_ALERT_TEMPLATE: process.env.WHATSAPP_ALERT_TEMPLATE,
    WHATSAPP_ALERT_TEMPLATE_LANGUAGE:
      process.env.WHATSAPP_ALERT_TEMPLATE_LANGUAGE,
    META_APP_SECRET: process.env.META_APP_SECRET,
    INSTAGRAM_VERIFY_TOKEN: process.env.INSTAGRAM_VERIFY_TOKEN,
    INSTAGRAM_IG_ID: process.env.INSTAGRAM_IG_ID,
    INSTAGRAM_PAGE_TOKEN: process.env.INSTAGRAM_PAGE_TOKEN,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_ASSISTANT_MODEL: process.env.OPENAI_ASSISTANT_MODEL,
    OPENAI_TRANSCRIBE_MODEL: process.env.OPENAI_TRANSCRIBE_MODEL,
    ASSISTANT_ENABLED: process.env.ASSISTANT_ENABLED,
    ASSISTANT_DAILY_LIMIT: process.env.ASSISTANT_DAILY_LIMIT,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_SARA_WHATSAPP_NUMBER:
      process.env.NEXT_PUBLIC_SARA_WHATSAPP_NUMBER,
  },
  /**
   * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially
   * useful for Docker builds.
   */
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  /**
   * Makes it so that empty strings are treated as undefined. `SOME_VAR: z.string()` and
   * `SOME_VAR=''` will throw an error.
   */
  emptyStringAsUndefined: true,
});
