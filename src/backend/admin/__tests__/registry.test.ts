import { nameKey } from "@/backend/services/customer/normalize";
import { ConflictException, ForbiddenException } from "@/utils/exceptions";
import { PAYMENT_METHOD } from "@/utils/labels";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "../prisma";
import { SECRET_FIELD, resolveRegistry, uncoveredModels } from "../kit/policy";
import { createRecord, deleteRecord, updateRecord } from "../kit/service";
import { adminRegistry } from "../registry";

const mockDb = vi.hoisted(() => ({
  business: {
    findUnique: vi.fn(),
    delete: vi.fn(),
  },
  payment: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  receipt: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("@/server/db", () => ({ db: mockDb }));

const TOTALS_NOTE = "Totals aren't recomputed from lines or payments.";
const SIGN_IN_ONLY = ["chat-link-tokens", "accounts", "sessions"];
const WITH_TOTALS = [
  "invoices",
  "invoice-lines",
  "receipts",
  "receipt-lines",
  "orders",
  "order-lines",
];

describe("sara admin registry", () => {
  const resolved = resolveRegistry(adminRegistry);
  const fieldsOf = (key: string) =>
    resolved.byKey.get(key)!.fields.map((f) => f.name);

  it("classifies every model", () =>
    expect(uncoveredModels(adminRegistry)).toEqual([]));

  it("registers the spec §7.2 keys in order", () =>
    expect(resolved.resources.map((r) => r.key)).toEqual([
      "users",
      "businesses",
      "business-hours",
      "business-closures",
      "services",
      "products",
      "product-options",
      "gallery-items",
      "customers",
      "bookings",
      "invoices",
      "invoice-lines",
      "receipts",
      "receipt-lines",
      "orders",
      "order-lines",
      "payments",
      "chat-identities",
      "chat-sessions",
      "chat-link-tokens",
      "accounts",
      "sessions",
    ]));

  it("maps each key to its model, title and group", () => {
    expect(
      resolved.resources.map((r) => [r.key, r.model, r.titleField, r.group]),
    ).toEqual([
      ["users", "User", "email", "People"],
      ["businesses", "Business", "name", "Businesses"],
      ["business-hours", "BusinessHours", "dayOfWeek", "Businesses"],
      ["business-closures", "BusinessClosure", "date", "Businesses"],
      ["services", "Service", "name", "Catalogue"],
      ["products", "Product", "name", "Catalogue"],
      ["product-options", "ProductOption", "name", "Catalogue"],
      ["gallery-items", "GalleryItem", "url", "Catalogue"],
      ["customers", "Customer", "name", "Customers"],
      ["bookings", "Booking", "clientName", "Sales"],
      ["invoices", "Invoice", "invoiceNumber", "Sales"],
      ["invoice-lines", "InvoiceLine", "name", "Sales"],
      ["receipts", "Receipt", "receiptNumber", "Sales"],
      ["receipt-lines", "ReceiptLine", "name", "Sales"],
      ["orders", "Order", "clientName", "Sales"],
      ["order-lines", "OrderLine", "name", "Sales"],
      ["payments", "Payment", "clientName", "Sales"],
      ["chat-identities", "ChatIdentity", "externalId", "Chat"],
      ["chat-sessions", "ChatSession", "state", "Chat"],
      ["chat-link-tokens", "ChatLinkToken", "externalId", "Sign-in"],
      ["accounts", "Account", "provider", "Sign-in"],
      ["sessions", "Session", "userId", "Sign-in"],
    ]);
  });

  it("excludes verification tokens, payment infrastructure, and internal assistant lifecycle records", () =>
    expect(Object.keys(adminRegistry.excluded)).toEqual([
      "AssistantConversation",
      "AssistantTurn",
      "AssistantAction",
      "AssistantUsage",
      "AssistantDailyUsage",
      "CheckoutAttempt",
      "MerchantAccount",
      "PaymentEffect",
      "PaymentEvent",
      "ProcessedChatMessage",
      "VerificationToken",
    ]));

  it("keeps payment infrastructure out of generic admin CRUD", () => {
    for (const name of [
      "MerchantAccount",
      "CheckoutAttempt",
      "PaymentEvent",
      "PaymentEffect",
    ]) {
      expect(Object.keys(adminRegistry.excluded)).toContain(name);
    }
    expect(uncoveredModels(adminRegistry)).toEqual([]);
  });

  it("exposes nothing secret", () =>
    expect(
      resolved.resources.flatMap((r) =>
        r.fields
          .filter((f) => SECRET_FIELD.test(f.name))
          .map((f) => `${r.key}.${f.name}`),
      ),
    ).toEqual([]));

  it("keeps the Google Calendar tokens off businesses", () => {
    const fields = fieldsOf("businesses");
    expect(fields).not.toContain("googleCalendarAccessToken");
    expect(fields).not.toContain("googleCalendarRefreshToken");
    // The rest of the calendar settings are not secret.
    expect(fields).toContain("googleCalendarId");
  });

  it("hides the link token, the session token and the account session state", () => {
    expect(fieldsOf("chat-link-tokens")).not.toContain("token");
    expect(fieldsOf("sessions")).not.toContain("sessionToken");
    expect(fieldsOf("accounts")).not.toContain("session_state");
    expect(fieldsOf("accounts")).not.toContain("access_token");
    expect(fieldsOf("accounts")).not.toContain("refresh_token");
    expect(fieldsOf("accounts")).not.toContain("id_token");
  });

  it("lets sign-in records be revoked only", () => {
    for (const key of SIGN_IN_ONLY) {
      expect(resolved.byKey.get(key)!.can).toEqual({
        create: false,
        update: false,
        delete: true,
      });
    }
  });

  it("lets every other resource be created, changed and deleted", () => {
    for (const resource of resolved.resources) {
      if (SIGN_IN_ONLY.includes(resource.key)) continue;
      expect(resource.can).toEqual({
        create: true,
        update: true,
        delete: true,
      });
    }
  });

  it("notes that totals aren't recomputed on the Sales documents", () => {
    for (const key of WITH_TOTALS) {
      expect(resolved.byKey.get(key)!.note).toBe(TOTALS_NOTE);
    }
  });

  it("adds a note only where the spec gives one", () =>
    expect(
      resolved.resources.filter((r) => r.note !== null).map((r) => r.key),
    ).toEqual([...WITH_TOTALS, "payments", "chat-sessions"]));

  it("warns that only offline payments can be managed here", () =>
    expect(resolved.byKey.get("payments")!.note).toBe(
      "Offline payments only. Provider payments can't be created, edited or deleted here.",
    ));

  it("warns that editing a chat session changes what Sara does next", () =>
    expect(resolved.byKey.get("chat-sessions")!.note).toBe(
      "Live chat state. Editing it changes what Sara does next in that chat.",
    ));

  it("no resource is keyed analytics", () =>
    expect(resolved.byKey.has("analytics")).toBe(false));

  it("no resource is keyed search-console", () =>
    expect(resolved.byKey.has("search-console")).toBe(false));
});

describe("the customers nameKey hook", () => {
  const resolved = resolveRegistry(adminRegistry);
  const customers = resolved.byKey.get("customers")!;
  const beforeWrite = customers.hooks.beforeWrite;
  if (!beforeWrite) throw new Error("customers has no beforeWrite hook");

  it("shows nameKey but never accepts it", () => {
    const field = customers.fields.find((f) => f.name === "nameKey")!;
    expect(field.readOnly).toBe(true);
    expect(field.required).toBe(false);
  });

  it("sets nameKey from a name on create", () =>
    expect(beforeWrite({ name: "Adaeze  Obi" }, "create").nameKey).toBe(
      nameKey("Adaeze  Obi"),
    ));

  it("sets nameKey from a name on update, keeping the other fields", () =>
    expect(
      beforeWrite(
        { name: " Chidi OKAFOR ", phone: "+2348031234567" },
        "update",
      ),
    ).toEqual({
      name: " Chidi OKAFOR ",
      phone: "+2348031234567",
      nameKey: "chidi okafor",
    }));

  it("leaves a write that doesn't set name alone", () => {
    const data = { phone: "+2348031234567" };
    expect(beforeWrite(data, "update")).toEqual({ phone: "+2348031234567" });
    expect(beforeWrite(data, "update")).not.toHaveProperty("nameKey");
  });
});

describe("payment and receipt admin write guards", () => {
  const resolved = resolveRegistry(adminRegistry);
  const businesses = resolved.byKey.get("businesses")!;
  const payments = resolved.byKey.get("payments")!;
  const receipts = resolved.byKey.get("receipts")!;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("exposes display labels for Bachs while preserving Paystack and Stripe", () => {
    expect(PAYMENT_METHOD.BACHS).toBe("Bachs");
    expect(PAYMENT_METHOD.PAYSTACK).toBe("Paystack");
    expect(PAYMENT_METHOD.STRIPE).toBe("Card");
  });

  it("rejects creating provider payments via generic admin CRUD", async () => {
    for (const method of ["BACHS", "PAYSTACK", "STRIPE"] as const) {
      await expect(
        createRecord(resolved, payments, {
          businessId: "biz_1",
          amount: "5000.00",
          method,
        }),
      ).rejects.toThrow(ForbiddenException);
    }
    expect(mockDb.payment.create).not.toHaveBeenCalled();
  });

  it("rejects altering or deleting a verified provider payment", async () => {
    mockDb.payment.findUnique.mockResolvedValue({
      id: "pay_1",
      businessId: "biz_1",
      method: "BACHS",
      reference: "bachs:live:chg_123",
      amount: "5000.00",
      clientName: "Ada",
    });

    await expect(
      updateRecord(resolved, payments, "pay_1", { amount: "100.00" }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      deleteRecord(resolved, payments, "pay_1"),
    ).rejects.toThrow(ForbiddenException);

    expect(mockDb.payment.update).not.toHaveBeenCalled();
    expect(mockDb.payment.delete).not.toHaveBeenCalled();
  });

  it("rejects updating an offline payment to BACHS", async () => {
    mockDb.payment.findUnique.mockResolvedValue({
      id: "pay_cash",
      businessId: "biz_1",
      method: "CASH",
      reference: null,
      amount: "2500.00",
      clientName: "Ada",
    });

    await expect(
      updateRecord(resolved, payments, "pay_cash", { method: "BACHS" }),
    ).rejects.toThrow(ForbiddenException);

    expect(mockDb.payment.update).not.toHaveBeenCalled();
  });

  it("allows creating an offline payment with a null reference", async () => {
    mockDb.business.findUnique.mockResolvedValue({ id: "biz_1" });
    mockDb.payment.create.mockResolvedValue({
      id: "pay_offline",
      businessId: "biz_1",
      amount: "2500.00",
      method: "CASH",
      reference: null,
      clientName: "Ada",
      business: { id: "biz_1", name: "Studio" },
    });

    const created = await createRecord(resolved, payments, {
      businessId: "biz_1",
      amount: "2500.00",
      method: "CASH",
      reference: null,
      clientName: "Ada",
    });

    expect(created.method).toBe("CASH");
    expect(created.reference).toBeNull();
    expect(mockDb.payment.create).toHaveBeenCalledTimes(1);
  });

  it("blocks edits to provider-backed receipt identities", async () => {
    mockDb.receipt.findUnique.mockResolvedValue({
      id: "rcp_1",
      slug: "rcp-1",
      publicId: "pub_1",
      businessId: "biz_1",
      paymentId: "pay_1",
      receiptNumber: "RCP-1001",
      paymentMethod: "BACHS",
      notes: null,
    });
    mockDb.payment.findUnique.mockResolvedValue({
      method: "BACHS",
      reference: "bachs:live:chg_123",
    });

    for (const patch of [
      { paymentMethod: "CASH" },
      { paymentId: null },
      { receiptNumber: "RCP-9999" },
      { publicId: "pub_other" },
      { slug: "rcp-other" },
      { businessId: "biz_2" },
    ]) {
      await expect(
        updateRecord(resolved, receipts, "rcp_1", patch),
      ).rejects.toThrow(ForbiddenException);
    }

    expect(mockDb.receipt.update).not.toHaveBeenCalled();
  });

  it("blocks deleting a provider-backed receipt", async () => {
    mockDb.receipt.findUnique.mockResolvedValue({
      id: "rcp_1",
      slug: "rcp-1",
      publicId: "pub_1",
      businessId: "biz_1",
      paymentId: "pay_1",
      receiptNumber: "RCP-1001",
      paymentMethod: "BACHS",
      notes: null,
    });

    await expect(
      deleteRecord(resolved, receipts, "rcp_1"),
    ).rejects.toThrow(ForbiddenException);

    expect(mockDb.receipt.delete).not.toHaveBeenCalled();
  });

  it("blocks creating a provider-backed receipt or linking an offline receipt to a provider payment", async () => {
    mockDb.payment.findUnique.mockResolvedValue({
      method: "BACHS",
      reference: "bachs:live:chg_123",
    });

    await expect(
      createRecord(resolved, receipts, {
        slug: "rcp-new",
        businessId: "biz_1",
        receiptNumber: "RCP-1002",
        total: "5000.00",
        amountPaid: "5000.00",
        paymentMethod: "BACHS",
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      createRecord(resolved, receipts, {
        slug: "rcp-linked",
        businessId: "biz_1",
        receiptNumber: "RCP-1003",
        total: "5000.00",
        amountPaid: "5000.00",
        paymentId: "pay_1",
      }),
    ).rejects.toThrow(ForbiddenException);

    mockDb.receipt.findUnique.mockResolvedValue({
      id: "rcp_offline",
      slug: "rcp-offline",
      publicId: "pub_offline",
      businessId: "biz_1",
      paymentId: null,
      receiptNumber: "RCP-1004",
      paymentMethod: "CASH",
      notes: null,
    });

    await expect(
      updateRecord(resolved, receipts, "rcp_offline", { paymentMethod: "BACHS" }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      updateRecord(resolved, receipts, "rcp_offline", { paymentId: "pay_1" }),
    ).rejects.toThrow(ForbiddenException);

    expect(mockDb.receipt.create).not.toHaveBeenCalled();
    expect(mockDb.receipt.update).not.toHaveBeenCalled();
  });

  it("allows non-identity updates on a provider-backed receipt even with explicit undefined identity keys", async () => {
    const existing = {
      id: "rcp_1",
      slug: "rcp-1",
      publicId: "pub_1",
      businessId: "biz_1",
      paymentId: "pay_1",
      receiptNumber: "RCP-1001",
      paymentMethod: "BACHS",
      notes: null,
      business: { id: "biz_1", name: "Studio" },
      customer: null,
      payment: { id: "pay_1", clientName: "Ada" },
    };
    mockDb.receipt.findUnique.mockResolvedValue(existing);
    mockDb.receipt.update.mockResolvedValue({ ...existing, notes: "Updated note" });

    const updated = await updateRecord(resolved, receipts, "rcp_1", {
      notes: "Updated note",
      paymentMethod: undefined,
    });

    expect(updated.notes).toBe("Updated note");
    expect(mockDb.receipt.update).toHaveBeenCalledTimes(1);
  });

  it("rejects deleting a business linked to a MerchantAccount", async () => {
    mockDb.business.findUnique.mockResolvedValue({
      id: "biz_1",
      name: "Studio",
      ownerId: "user_1",
    });
    mockDb.business.delete.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        "Foreign key constraint violated on MerchantAccount_businessId_fkey",
        { code: "P2003", clientVersion: "6.19.3" },
      ),
    );

    await expect(
      deleteRecord(resolved, businesses, "biz_1"),
    ).rejects.toThrow(ConflictException);
  });
});
