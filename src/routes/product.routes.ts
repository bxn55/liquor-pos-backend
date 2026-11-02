import { Router, Request, Response } from 'express';
import prisma from '../prisma';
import { authenticate } from '../middleware/auth';

const router = Router();

// Require login for catalog access
router.use(authenticate);

// GET /api/products - List all products or search by query (?q=guinness)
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

// GET /api/products/barcode/:barcode - Direct scanner lookup
router.get('/barcode/:barcode', async (req: Request, res: Response): Promise<void> => {
  try {
    const barcode = req.params.barcode as string;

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

export default router;
