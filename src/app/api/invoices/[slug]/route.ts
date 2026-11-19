import { slugParamValidator } from "@/backend/validators/index.validator";
import type { z } from "zod";
import {
  authMiddleware,
  bodyValidatorMiddleware,
  pathParamValidatorMiddleware,
  withMiddleware,
} from "@/backend/middleware";
import {
  updateInvoiceValidatorSchema,
  type UpdateInvoiceValidatorSchema,
} from "@/backend/validators/invoice.validator";
import { invoiceOrderSelect, publicBusinessSelect } from "@/backend/selects";
import { db } from "@/server/db";
import { invoiceMutations } from "@/backend/services/invoice/mutations";
import { type ApiResponse, type InvoiceListItem } from "@/types";
import {
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from "@/utils/exceptions";
import { type Invoice } from "@prisma/client";
import { NextResponse } from "next/server";

/**
 * @body UpdateInvoiceValidatorSchema
 * @pathParams slugParamValidator
 * @description Updates an existing invoice for the authenticated user's business.
 * @contentType application/json
 * @auth bearer
 */
export const PUT = withMiddleware<
  UpdateInvoiceValidatorSchema,
  z.output<typeof slugParamValidator>,
  null
>(
  async (request, { params }) => {
    try {
      const payload = request.validatedData!;
      const user = request.user!;
      const { slug } = params!;

      const invoice = await db.invoice.findUnique({
        where: { slug },
        include: { business: { select: { ownerId: true } } },
      });

      if (!invoice) {
        throw new NotFoundException("Invoice not found");
      }

      if (invoice.business.ownerId !== user.id) {
        throw new ForbiddenException(
          "You are not authorized to update this invoice",
        );
      }

      const updatedInvoice = await invoiceMutations.update(
        invoice.businessId,
        invoice.slug,
        payload,
      );

      const response: ApiResponse<Invoice> = {
        status: 200,
        message: "Invoice updated successfully",
        data: updatedInvoice,
      };

      return NextResponse.json(response);
    } catch (error: any) {
      if (error.statusCode) throw error;
      throw new InternalServerErrorException(
        `An error occurred while updating invoice: ${error.message}`,
      );
    }
  },
  [
    authMiddleware,
    pathParamValidatorMiddleware(slugParamValidator),
    bodyValidatorMiddleware(updateInvoiceValidatorSchema),
  ],
);

/**
 * @pathParams slugParamValidator
 * @description Deletes an existing invoice for the authenticated user's business.
 * @auth bearer
 */
export const DELETE = withMiddleware<
  null,
  z.output<typeof slugParamValidator>,
  null
>(
  async (request, { params }) => {
    try {
      const user = request.user!;
      const { slug } = params!;

      const invoice = await db.invoice.findUnique({
        where: { slug },
        include: { business: { select: { ownerId: true } } },
      });

      if (!invoice) {
        throw new NotFoundException("Invoice not found");
      }

      if (invoice.business.ownerId !== user.id) {
        throw new ForbiddenException(
          "You are not authorized to delete this invoice",
        );
      }

      const deletedInvoice = await db.invoice.delete({
        where: { slug },
      });

      const response: ApiResponse<Invoice> = {
        status: 200,
        message: "Invoice deleted successfully",
        data: deletedInvoice,
      };

      return NextResponse.json(response);
    } catch (error: any) {
      if (error.statusCode) throw error;
      throw new InternalServerErrorException(
        `An error occurred while deleting invoice: ${error.message}`,
      );
    }
  },
  [authMiddleware, pathParamValidatorMiddleware(slugParamValidator)],
);

/**
 * @pathParams slugParamValidator
 * @description Retrieves a single invoice by slug for the authenticated user's business.
 * @auth bearer
 */
export const GET = withMiddleware<
  null,
  z.output<typeof slugParamValidator>,
  null
>(
  async (request, { params }) => {
    try {
      const user = request.user!;
      const { slug } = params!;

      const invoice = await db.invoice.findUnique({
        where: { slug },
        include: {
          lines: { include: { service: true }, orderBy: { position: "asc" } },
          business: { select: publicBusinessSelect },
          booking: {
            select: {
              id: true,
              slug: true,
              clientName: true,
              startTime: true,
            },
          },
          payments: true,
          order: { select: invoiceOrderSelect },
          _count: {
            select: {
              payments: true,
            },
          },
        },
      });

      if (!invoice) {
        throw new NotFoundException("Invoice not found");
      }

      if (invoice.business.ownerId !== user.id) {
        throw new ForbiddenException(
          "You are not authorized to view this invoice",
        );
      }

      const response: ApiResponse<InvoiceListItem> = {
        status: 200,
        message: "Invoice retrieved successfully",
        data: invoice,
      };

      return NextResponse.json(response);
    } catch (error: any) {
      if (error.statusCode) throw error;
      throw new InternalServerErrorException(
        `An error occurred while fetching invoice: ${error.message}`,
      );
    }
  },
  [authMiddleware, pathParamValidatorMiddleware(slugParamValidator)],
);
