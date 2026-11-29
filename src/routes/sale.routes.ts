import { Router, Response } from 'express';
import { PaymentType, ShiftStatus, Prisma, Role } from '@prisma/client';
import prisma from '../prisma';
import { authenticate, AuthenticatedRequest } from '../middleware/auth';

const router = Router();
router.use(authenticate);

interface CheckoutItemInput {
  productId: string;
  quantity: number;
  overrideUnitPrice?: number;
}

// ---------------------------------------------------------------------------
// POST /api/sales - Process multi-item checkout inside an atomic transaction
// ---------------------------------------------------------------------------
router.post('/', async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const {
      items,
      paymentType,
      cashTendered = 0,
      mobileTendered = 0,
      mpesaRefCode,
      approvalPin,
    } = req.body as {
      items: CheckoutItemInput[];
      paymentType: PaymentType;
      cashTendered?: number;
      mobileTendered?: number;
      mpesaRefCode?: string;
      approvalPin?: string;
    };

    const cashierId = req.user!.userId;

    // 1. Validate cart & payment method
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Cart must contain at least one item' });
      return;
    }

    if (!paymentType || !Object.values(PaymentType).includes(paymentType)) {
      res.status(400).json({ error: 'Valid paymentType is required (CASH, MOBILE_MONEY, SPLIT)' });
      return;
    }

    // 2. Enforce Owner approval PIN if any item includes a price override
    const hasPriceOverride = items.some(
      (item) => item.overrideUnitPrice !== undefined && item.overrideUnitPrice !== null
    );

    if (hasPriceOverride && req.user!.role !== Role.OWNER) {
      if (!approvalPin || typeof approvalPin !== 'string') {
        res.status(403).json({
          error: 'Owner approvalPin is required to override item prices',
        });
        return;
      }

      const authorizingOwner = await prisma.user.findFirst({
        where: {
          role: Role.OWNER,
          approvalPin: approvalPin.trim(),
        },
        select: { id: true },
      });

      if (!authorizingOwner) {
        res.status(403).json({
          error: 'Invalid owner approval PIN for price override',
        });
        return;
      }
    }

    // 3. Verify the cashier has an active OPEN shift
    const activeShift = await prisma.shift.findFirst({
      where: { cashierId, status: ShiftStatus.OPEN },
    });

    if (!activeShift) {
      res.status(403).json({ error: 'Cannot process sale: no active OPEN shift found' });
      return;
    }

    // 4. Validate M-Pesa code requirement for mobile/split payments
    const cleanMpesaRef = mpesaRefCode ? String(mpesaRefCode).trim().toUpperCase() : null;
    if ((paymentType === PaymentType.MOBILE_MONEY || paymentType === PaymentType.SPLIT) && !cleanMpesaRef) {
      res.status(400).json({ error: 'mpesaRefCode is required for MOBILE_MONEY or SPLIT payments' });
      return;
    }

    // 5. Execute stock check, pricing math, sale creation & inventory decrement atomically
    const completedSale = await prisma.$transaction(async (tx) => {
      let totalAmount = 0;
      let costTotal = 0;

      const preparedItems: Array<{
        productId: string;
        quantity: number;
        unitPrice: number;
        costPrice: number;
        totalPrice: number;
        isPriceOverridden: boolean;
        originalPrice: number | null;
      }> = [];

      for (const item of items) {
        const qty = Number(item.quantity);
        if (!item.productId || qty <= 0 || !Number.isInteger(qty)) {
          throw new Error(`Invalid quantity for product ${item.productId}`);
        }

        const product = await tx.product.findUnique({
          where: { id: item.productId },
        });

        if (!product) {
          throw new Error(`Product not found: ${item.productId}`);
        }

        if (product.stockQuantity < qty) {
          throw new Error(
            `Insufficient stock for ${product.name} (requested: ${qty}, available: ${product.stockQuantity})`
          );
        }

        // Determine unit price: authorized override > wholesale threshold > standard retail
        const standardPrice = Number(product.sellingPrice);
        const qualifiesWholesale =
          product.wholesaleMinQty !== null &&
          product.wholesalePrice !== null &&
          qty >= product.wholesaleMinQty;

        const basePrice = qualifiesWholesale ? Number(product.wholesalePrice) : standardPrice;
        const isPriceOverridden =
          item.overrideUnitPrice !== undefined && item.overrideUnitPrice !== null;

        if (isPriceOverridden) {
          const overrideVal = Number(item.overrideUnitPrice);
          if (Number.isNaN(overrideVal) || overrideVal <= 0) {
            throw new Error(`Invalid override price for ${product.name}`);
          }
        }

        const effectiveUnitPrice = isPriceOverridden ? Number(item.overrideUnitPrice) : basePrice;

        const unitCost = Number(product.costPrice);
        const lineTotal = effectiveUnitPrice * qty;
        const lineCost = unitCost * qty;

        totalAmount += lineTotal;
        costTotal += lineCost;

        preparedItems.push({
          productId: product.id,
          quantity: qty,
          unitPrice: effectiveUnitPrice,
          costPrice: unitCost,
          totalPrice: lineTotal,
          isPriceOverridden,
          originalPrice: isPriceOverridden ? basePrice : null,
        });

        // Deduct inventory
        await tx.product.update({
          where: { id: product.id },
          data: { stockQuantity: { decrement: qty } },
        });
      }

      // 6. Verify tender covers total bill
      const cashIn = Number(cashTendered) || 0;
      const mobileIn = Number(mobileTendered) || 0;
      const totalTendered = cashIn + mobileIn;

      if (totalTendered < totalAmount) {
        throw new Error(
          `Insufficient payment: total is KES ${totalAmount}, tendered KES ${totalTendered}`
        );
      }

      const changeReturned = cashIn > 0 ? Math.max(0, totalTendered - totalAmount) : 0;

      // Generate unique receipt number (e.g., RCP-1763324000123-482)
      const receiptNumber = `RCP-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

      return tx.sale.create({
        data: {
          receiptNumber,
          cashierId,
          shiftId: activeShift.id,
          totalAmount,
          costTotal,
          paymentType,
          cashTendered: cashIn,
          mobileTendered: mobileIn,
          mpesaRefCode: cleanMpesaRef,
          changeReturned,
          items: {
            create: preparedItems,
          },
        },
        include: {
          items: {
            include: {
              product: { select: { name: true, barcode: true } },
            },
          },
        },
      });
    });

    res.status(201).json({
      message: 'Sale completed successfully',
      sale: completedSale,
    });
  } catch (error: unknown) {
    // Handle duplicate M-Pesa reference code (Prisma unique constraint P2002)
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      res.status(409).json({ error: 'Duplicate M-Pesa reference code: this transaction was already used' });
      return;
    }

    const message = error instanceof Error ? error.message : 'Checkout failed';
    const isClientError =
      message.includes('Insufficient') ||
      message.includes('not found') ||
      message.includes('Invalid quantity') ||
      message.includes('Invalid override');

    if (isClientError) {
      res.status(400).json({ error: message });
      return;
    }

    console.error('Checkout error:', error);
    res.status(500).json({ error: 'Failed to process checkout' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/sales - List recent sales (optionally filtered by ?shiftId=...)
// ---------------------------------------------------------------------------
router.get('/', async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const shiftId = req.query.shiftId as string | undefined;

    const sales = await prisma.sale.findMany({
      where: shiftId ? { shiftId } : undefined,
      include: {
        cashier: { select: { fullName: true, username: true } },
        items: {
          include: {
            product: { select: { name: true, barcode: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json({ count: sales.length, sales });
  } catch (error) {
    console.error('Fetch sales error:', error);
    res.status(500).json({ error: 'Failed to retrieve sales' });
  }
});

export default router;
