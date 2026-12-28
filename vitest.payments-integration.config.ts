import path from "node:path";
import { defineConfig } from "vitest/config";

const raw = process.env.PAYMENTS_TEST_DATABASE_URL;
if (!raw) {
  throw new Error(
    "PAYMENTS_TEST_DATABASE_URL is required for payment integration tests",
  );
}

let url: URL;
try {
  url = new URL(raw);
} catch {
  throw new Error("Invalid PAYMENTS_TEST_DATABASE_URL");
}

if (
  !["postgres:", "postgresql:"].includes(url.protocol) ||
  !["localhost", "127.0.0.1"].includes(url.hostname) ||
  url.pathname !== "/sara_payments_test"
) {
  throw new Error(
    "Payment integration requires localhost/127.0.0.1 and database sara_payments_test",
  );
}

// Only this explicitly checked URL may reach Prisma. Never load a development .env.
process.env.DATABASE_URL = raw;
process.env.DIRECT_URL = raw;
delete process.env.SKIP_ENV_VALIDATION;
Object.assign(process.env, { NODE_ENV: "test" });

// Force sandbox stub credentials; never inherit live credentials from the host.
process.env.AUTH_SECRET = "payments-integration-auth-secret";
process.env.CLOUDINARY_API_KEY = "offline-integration";
process.env.CLOUDINARY_API_SECRET = "offline-integration";
process.env.CLOUDINARY_CLOUD_NAME = "offline-integration";
process.env.BACHS_ENV = "sandbox";
process.env.BACHS_CHECKOUT_MODE = "all";
process.env.BACHS_API_KEY = "bachs_test_offline_stub_key";
process.env.BACHS_WEBHOOK_SECRET = "whsec_test_offline_stub_secret";
process.env.BACHS_PLATFORM_FEE_BPS = "150";
process.env.PAYSTACK_SECRET_KEY = "sk_test_offline_stub";
process.env.PAYSTACK_PUBLIC_KEY = "pk_test_offline_stub";
process.env.PAYSTACK_WEBHOOK_SECRET = "whsec_paystack_offline_stub";
process.env.RESEND_API_KEY = "re_test_offline_stub";
process.env.EMAIL_FROM = "Sara Test <test@sara.local>";
process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    include: ["src/backend/services/payments/collection.integration.test.ts"],
    fileParallelism: false,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      types: path.resolve(__dirname, "./types"),
    },
  },
});
