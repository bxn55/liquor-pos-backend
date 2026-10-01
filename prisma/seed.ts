import { PrismaClient, Role, ProductType } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('Starting database seed...');

  // 1. Clean existing records (optional, ensures clean slate)
  await prisma.saleItem.deleteMany();
  await prisma.sale.deleteMany();
  await prisma.pettyCashExpense.deleteMany();
  await prisma.stockAdjustment.deleteMany();
  await prisma.priceHistory.deleteMany();
  await prisma.shift.deleteMany();
  await prisma.product.deleteMany();
  await prisma.user.deleteMany();

  // 2. Create Users
  const defaultPassword = await bcrypt.hash('123456', 10);

  const owner = await prisma.user.create({
    data: {
      fullName: 'Ban',
      username: 'owner',
      passwordHash: defaultPassword,
      role: Role.OWNER,
      approvalPin: '1234', // 4-digit PIN for manager overrides & cart voids
    },
  });

  const cashier = await prisma.user.create({
    data: {
      fullName: 'Spongebob',
      username: 'cashier',
      passwordHash: defaultPassword,
      role: Role.CASHIER,
    },
  });

  console.log(`Created users: ${owner.username} (Owner) & ${cashier.username} (Cashier)`);

  // 3. Seed Initial Inventory
  const sampleProducts = [
    // --- QUARTERS (250ml) ---
    {
      name: 'Chrome Vodka 250ml',
      barcode: '616110001001',
      type: ProductType.QUARTER,
      costPrice: 220.0,
      sellingPrice: 280.0,
      wholesaleMinQty: 24, // Full crate/carton
      wholesalePrice: 250.0,
      stockQuantity: 48,
      lowStockAlert: 10,
    },
    {
      name: 'Kenya Cane Coconut 250ml',
      barcode: '616110001002',
      type: ProductType.QUARTER,
      costPrice: 240.0,
      sellingPrice: 300.0,
      wholesaleMinQty: 24,
      wholesalePrice: 270.0,
      stockQuantity: 36,
      lowStockAlert: 8,
    },

    // --- HALFS (375ml / 350ml) ---
    {
      name: 'Gilbeys Gin 375ml',
      barcode: '616110002001',
      type: ProductType.HALF,
      costPrice: 580.0,
      sellingPrice: 750.0,
      wholesaleMinQty: 12,
      wholesalePrice: 680.0,
      stockQuantity: 24,
      lowStockAlert: 6,
    },
    {
      name: 'Viceroy Brandy 375ml',
      barcode: '616110002002',
      type: ProductType.HALF,
      costPrice: 620.0,
      sellingPrice: 800.0,
      wholesaleMinQty: 12,
      wholesalePrice: 720.0,
      stockQuantity: 20,
      lowStockAlert: 5,
    },

    // --- FULL BOTTLES (750ml / 1L) ---
    {
      name: 'Jameson Irish Whiskey 750ml',
      barcode: '616110003001',
      type: ProductType.FULL_750ML,
      costPrice: 2500.0,
      sellingPrice: 3200.0,
      wholesaleMinQty: 6,
      wholesalePrice: 2900.0,
      stockQuantity: 15,
      lowStockAlert: 4,
    },
    {
      name: 'Johnnie Walker Black Label 750ml',
      barcode: '616110003002',
      type: ProductType.FULL_750ML,
      costPrice: 3500.0,
      sellingPrice: 4500.0,
      wholesaleMinQty: 6,
      wholesalePrice: 4000.0,
      stockQuantity: 12,
      lowStockAlert: 3,
    },

    // --- BEERS & CANS (500ml / 330ml) ---
    {
      name: 'Tusker Lager Can 500ml',
      barcode: '616110004001',
      type: ProductType.CAN,
      costPrice: 200.0,
      sellingPrice: 250.0,
      wholesaleMinQty: 24, // 1 crate/pack
      wholesalePrice: 225.0,
      stockQuantity: 72,
      lowStockAlert: 15,
    },
    {
      name: 'White Cap Lager Can 500ml',
      barcode: '616110004002',
      type: ProductType.CAN,
      costPrice: 210.0,
      sellingPrice: 260.0,
      wholesaleMinQty: 24,
      wholesalePrice: 235.0,
      stockQuantity: 48,
      lowStockAlert: 12,
    },
    {
      name: 'Guarana Can 330ml',
      barcode: '616110004003',
      type: ProductType.CAN,
      costPrice: 150.0,
      sellingPrice: 200.0,
      wholesaleMinQty: 24,
      wholesalePrice: 175.0,
      stockQuantity: 60,
      lowStockAlert: 12,
    },

    // --- SOFT DRINKS & MIXERS ---
    {
      name: 'Krest Bitter Lemon 300ml',
      barcode: '616110005001',
      type: ProductType.SOFT_DRINK,
      costPrice: 60.0,
      sellingPrice: 100.0,
      wholesaleMinQty: 24,
      wholesalePrice: 80.0,
      stockQuantity: 40,
      lowStockAlert: 10,
    },
    {
      name: 'Mineral Water 500ml',
      barcode: '616110005002',
      type: ProductType.SOFT_DRINK,
      costPrice: 30.0,
      sellingPrice: 60.0,
      wholesaleMinQty: 24,
      wholesalePrice: 45.0,
      stockQuantity: 50,
      lowStockAlert: 10,
    },

    // --- SNACKS & EXTRAS ---
    {
      name: 'Salted Peanuts 50g',
      barcode: '616110006001',
      type: ProductType.SNACK,
      costPrice: 35.0,
      sellingPrice: 60.0,
      wholesaleMinQty: null,
      wholesalePrice: null,
      stockQuantity: 30,
      lowStockAlert: 5,
    },
    {
      name: 'Disposable Cups (Pack of 10)',
      barcode: '616110006002',
      type: ProductType.SNACK,
      costPrice: 50.0,
      sellingPrice: 100.0,
      wholesaleMinQty: null,
      wholesalePrice: null,
      stockQuantity: 25,
      lowStockAlert: 5,
    },
  ];

  for (const item of sampleProducts) {
    await prisma.product.create({
      data: item,
    });
  }

  console.log(`Seeded ${sampleProducts.length} liquor and lounge products.`);
}

main()
  .catch((e) => {
    console.error('Error during database seeding:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
