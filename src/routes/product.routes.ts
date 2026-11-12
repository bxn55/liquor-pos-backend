import { Router, Request, Response } from 'express';
import { Role } from '@prisma/client';
import prisma from '../prisma';
import { authenticate, requireRole, AuthenticatedRequest } from '../middleware/auth';

const router = Router();

// All catalog operations require a valid token
router.use(authenticate);

// ---------------------------------------------------------------------------
// GET /api/products - List all products or search by query (?q=guinness)
// ---------------------------------------------------------------------------
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const searchQuery = req.query.q as string | undefined;

    const products = await prisma.product.findMany({
      where: searchQuery
        ? {
            OR: [
              { name: { contains: searchQuery, mode: 'insensitive' } },
              { barcode: { contains: searchQuery } },
            ],
          }
        : undefined,
      orderBy: { name: 'asc' },
    });

    res.json({ count: products.length, products });
  } catch (error) {
    console.error('Error fetching products:', error);
    res.status(500).json({ error: 'Failed to retrieve products' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/products/barcode/:barcode - Direct scanner lookup
// ---------------------------------------------------------------------------
router.get('/barcode/:barcode', async (req: Request, res: Response): Promise<void> => {
  try {
    const barcode = req.params.barcode as string;

    if (!barcode) {
      res.status(400).json({ error: 'Barcode parameter is required' });
      return;
    }

    const product = await prisma.product.findUnique({
      where: { barcode },
    });

    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    res.json(product);
  } catch (error) {
    console.error('Barcode lookup error:', error);
    res.status(500).json({ error: 'Failed to query barcode' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/products - Add a new product (Owner only)
// ---------------------------------------------------------------------------
router.post('/', requireRole(Role.OWNER), async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const {
      name,
      barcode,
      type,
      costPrice,
      sellingPrice,
      wholesaleMinQty,
      wholesalePrice,
      stockQuantity,
      lowStockAlert,
    } = req.body;

    if (!name || !barcode || !costPrice || !sellingPrice) {
      res.status(400).json({ error: 'name, barcode, costPrice, and sellingPrice are required' });
      return;
    }

    const existing = await prisma.product.findUnique({
      where: { barcode: String(barcode).trim() },
    });

    if (existing) {
      res.status(409).json({ error: `Product with barcode ${barcode} already exists (${existing.name})` });
      return;
    }

    const newProduct = await prisma.product.create({
      data: {
        name: String(name).trim(),
        barcode: String(barcode).trim(),
        type: type || 'BOTTLE',
        costPrice: Number(costPrice),
        sellingPrice: Number(sellingPrice),
        wholesaleMinQty: wholesaleMinQty ? Number(wholesaleMinQty) : null,
        wholesalePrice: wholesalePrice ? Number(wholesalePrice) : null,
        stockQuantity: Number(stockQuantity) || 0,
        lowStockAlert: Number(lowStockAlert) || 5,
      },
    });

    res.status(201).json(newProduct);
  } catch (error) {
    console.error('Create product error:', error);
    res.status(500).json({ error: 'Failed to create product' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/products/:id/price - Update price + audit history (Owner only)
// ---------------------------------------------------------------------------
router.patch('/:id/price', requireRole(Role.OWNER), async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string;
    const { newSellingPrice, newCostPrice } = req.body;

    if (newSellingPrice === undefined && newCostPrice === undefined) {
      res.status(400).json({ error: 'Provide at least newSellingPrice or newCostPrice' });
      return;
    }

    const product = await prisma.product.findUnique({ where: { id } });
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    // Atomic price update + PriceHistory audit log
    const updated = await prisma.$transaction(async (tx) => {
      const effectiveNewSelling =
        newSellingPrice !== undefined ? Number(newSellingPrice) : Number(product.sellingPrice);
      const effectiveNewCost =
        newCostPrice !== undefined ? Number(newCostPrice) : Number(product.costPrice);

      const saved = await tx.product.update({
        where: { id },
        data: {
          sellingPrice: effectiveNewSelling,
          costPrice: effectiveNewCost,
        },
      });

      await tx.priceHistory.create({
        data: {
          productId: id,
          oldCostPrice: product.costPrice,
          newCostPrice: effectiveNewCost,
          oldSellingPrice: product.sellingPrice,
          newSellingPrice: effectiveNewSelling,
          changedByUserId: req.user!.userId,
        },
      });

      return saved;
    });

    res.json({ message: 'Price updated and logged to history', product: updated });
  } catch (error) {
    console.error('Update price error:', error);
    res.status(500).json({ error: 'Failed to update product price' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/products/:id/stock - Adjust or restock inventory
// ---------------------------------------------------------------------------
router.patch('/:id/stock', async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string;
    const { quantityToAdd, newStockQuantity } = req.body;

    if (quantityToAdd === undefined && newStockQuantity === undefined) {
      res.status(400).json({ error: 'Provide either quantityToAdd (restock) or newStockQuantity (manual count)' });
      return;
    }

    const product = await prisma.product.findUnique({ where: { id } });
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const updated = await prisma.product.update({
      where: { id },
      data: {
        stockQuantity:
          newStockQuantity !== undefined
            ? Number(newStockQuantity)
            : { increment: Number(quantityToAdd) },
      },
    });

    res.json({
      message: 'Stock updated successfully',
      id: updated.id,
      name: updated.name,
      previousStock: product.stockQuantity,
      currentStock: updated.stockQuantity,
    });
  } catch (error) {
    console.error('Update stock error:', error);
    res.status(500).json({ error: 'Failed to adjust stock' });
  }
});

export default router;

