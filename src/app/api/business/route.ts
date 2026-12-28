import {
  authMiddleware,
  bodyValidatorMiddleware,
  sameOriginMiddleware,
  withMiddleware,
} from "@/backend/middleware";
import {
  ownerBusinessSelect,
  toOwnerBusiness,
  type OwnerBusiness,
} from "@/backend/selects";
import { atlasService } from "@/backend/services/atlas";
import {
  businessValidatorSchema,
  updateBusinessValidatorSchema,
  type BusinessValidatorSchema,
  type UpdateBusinessValidatorSchema,
} from "@/backend/validators/business.validator";
import { db } from "@/server/db";
import type { ApiResponse } from "@/types";
import {
  BadRequestException,
  ConflictException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
} from "@/utils/exceptions";
import { NextResponse } from "next/server";
import slugify from "slugify";

export const runtime = "nodejs";

/**
 * @description Gets the business for the authenticated user.
 * @auth bearer
 */
export const GET = withMiddleware<null, null, null>(
  async (request) => {
    try {
      const user = request.user!;
      const business = user.business;

      if (!business) {
        throw new NotFoundException("Business not found for this user");
      }

      const response: ApiResponse<OwnerBusiness> = {
        status: 200,
        message: "Business retrieved successfully",
        data: toOwnerBusiness(business),
      };

      return NextResponse.json(response);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const message = error instanceof Error ? error.message : "Unknown error";
      throw new InternalServerErrorException(
        `An error occurred while fetching business: ${message}`,
      );
    }
  },
  [authMiddleware],
);

/**
 * @body BusinessValidatorSchema
 * @description Creates a new business for the authenticated user.
 * @contentType multipart/form-data
 * @auth bearer
 */
export const POST = withMiddleware<BusinessValidatorSchema, null, null>(
  async (request) => {
    try {
      const payload = request.validatedData!;
      const user = request.user!;

      if (user.business) {
        throw new ConflictException("You already have a business registered");
      }

      const businessData = { ...payload };

      // --- Slug ---
      const slug =
        businessData.slug ||
        slugify(businessData.name, { lower: true, strict: true });

      const existingSlug = await db.business.findUnique({ where: { slug } });
      if (existingSlug) {
        throw new ConflictException("A business with this slug already exists");
      }

      // --- Atlas auto-geocoding (address → lat/lng) ---
      if (
        businessData.address &&
        !businessData.latitude &&
        !businessData.longitude
      ) {
        try {
          const parts = [
            businessData.address,
            businessData.city,
            businessData.state,
            businessData.country,
          ]
            .filter(Boolean)
            .join(", ");
          const results = await atlasService.geocode(parts, {
            limit: 1,
            country: "NG",
          });
          if (results.length > 0) {
            businessData.latitude = results[0]!.lat;
            businessData.longitude = results[0]!.lon;
          }
        } catch (geoError) {
          // Geocoding failure is non-fatal — business is still created without coordinates
          const message =
            geoError instanceof Error ? geoError.message : "Unknown error";
          console.warn("Atlas geocoding failed:", message);
        }
      }

      // --- Persist ---
      const business = await db.business.create({
        data: {
          ...businessData,
          slug,
          ownerId: user.id,
        },
        select: ownerBusinessSelect,
      });

      const response: ApiResponse<OwnerBusiness> = {
        status: 201,
        message: "Business created successfully",
        data: toOwnerBusiness(business),
      };

      return NextResponse.json(response, { status: 201 });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const message = error instanceof Error ? error.message : "Unknown error";
      throw new InternalServerErrorException(
        `An error occurred while creating business: ${message}`,
      );
    }
  },
  [
    authMiddleware,
    sameOriginMiddleware,
    bodyValidatorMiddleware(businessValidatorSchema),
  ],
);

/**
 * @body UpdateBusinessValidatorSchema
 * @description Updates the existing business for the authenticated user.
 * @contentType application/json
 * @auth bearer
 */
export const PUT = withMiddleware<UpdateBusinessValidatorSchema, null, null>(
  async (request) => {
    try {
      const payload = request.validatedData!;
      const user = request.user!;

      if (!user.business) {
        throw new NotFoundException("No business found to update");
      }

      let slug = user.business.slug;

      if (payload.name || payload.slug) {
        if (payload.name) {
          slug = slugify(payload.name, { lower: true, strict: true });
        } else if (payload.slug) {
          slug = payload.slug;
        }
        // Check if new slug is taken by someone else
        if (slug !== user.business.slug) {
          const existingBusinessWithSlug = await db.business.findUnique({
            where: { slug },
          });
          if (existingBusinessWithSlug) {
            throw new ConflictException(
              "A business with this slug already exists",
            );
          }
        }
      }

      // Check the state the business will be in after this patch: fields left
      // out keep their saved values.
      const nextOffersPickup =
        payload.offersPickup ?? user.business.offersPickup;
      const nextAddress = payload.address ?? user.business.address;
      if (nextOffersPickup && !nextAddress?.trim()) {
        throw new BadRequestException("Add your business address for pickup");
      }

      const nextOffersDelivery =
        payload.offersDelivery ?? user.business.offersDelivery;
      const nextDeliveryFee =
        payload.deliveryFee !== undefined
          ? payload.deliveryFee
          : user.business.deliveryFee;
      if (
        nextOffersDelivery &&
        (nextDeliveryFee === null || nextDeliveryFee === undefined)
      ) {
        throw new BadRequestException(
          "Set a delivery fee, or 0 for free delivery",
        );
      }

      const business = await db.business.update({
        where: { ownerId: user.id },
        data: {
          ...payload,
          slug,
        },
        select: ownerBusinessSelect,
      });

      const response: ApiResponse<OwnerBusiness> = {
        status: 200,
        message: "Business updated successfully",
        data: toOwnerBusiness(business),
      };

      return NextResponse.json(response);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const message = error instanceof Error ? error.message : "Unknown error";
      throw new InternalServerErrorException(
        `An error occurred while updating business: ${message}`,
      );
    }
  },
  [
    authMiddleware,
    sameOriginMiddleware,
    bodyValidatorMiddleware(updateBusinessValidatorSchema),
  ],
);

/**
 * @description Deletes an unused business for the authenticated user.
 *              Refuses deletion when active payment accounts, outstanding
 *              payments, or retained financial/customer history exist.
 * @auth bearer
 */
export const DELETE = withMiddleware<null, null, null>(
  async (request) => {
    try {
      const user = request.user!;
      const business = user.business;

      if (!business || business.ownerId !== user.id) {
        throw new NotFoundException("No business found to delete");
      }

      const [
        merchantAccountCount,
        checkoutAttemptCount,
        paymentCount,
        invoiceCount,
        receiptCount,
        bookingCount,
        orderCount,
      ] = await Promise.all([
        db.merchantAccount.count({ where: { businessId: business.id } }),
        db.checkoutAttempt.count({
          where: { merchant: { businessId: business.id } },
        }),
        db.payment.count({ where: { businessId: business.id } }),
        db.invoice.count({ where: { businessId: business.id } }),
        db.receipt.count({ where: { businessId: business.id } }),
        db.booking.count({ where: { businessId: business.id } }),
        db.order.count({ where: { businessId: business.id } }),
      ]);

      const hasProtectedRecords =
        Boolean(business.paystackSubaccountCode) ||
        merchantAccountCount > 0 ||
        checkoutAttemptCount > 0 ||
        paymentCount > 0 ||
        invoiceCount > 0 ||
        receiptCount > 0 ||
        bookingCount > 0 ||
        orderCount > 0;

      if (hasProtectedRecords) {
        throw new ConflictException(
          "This business cannot be deleted because it has an active payment account, outstanding payments, or retained transaction history. Contact support at /support for help closing your account.",
        );
      }

      await db.business.delete({
        where: { ownerId: user.id },
      });

      const response: ApiResponse<null> = {
        status: 200,
        message: "Business deleted successfully",
        data: null,
      };

      return NextResponse.json(response);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const message = error instanceof Error ? error.message : "Unknown error";
      throw new InternalServerErrorException(
        `An error occurred while deleting business: ${message}`,
      );
    }
  },
  [authMiddleware, sameOriginMiddleware],
);
