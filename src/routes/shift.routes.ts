import { Router, Response } from 'express';
import { ShiftStatus, PaymentType, Role } from '@prisma/client';
import prisma from '../prisma';
import { authenticate, requireRole, AuthenticatedRequest } from '../middleware/auth';

const router = Router();
router.use(authenticate);

// ---------------------------------------------------------------------------
// GET /api/shifts/current - Check logged-in user's active OPEN shift
// ---------------------------------------------------------------------------
router.get('/current', async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const activeShift = await prisma.shift.findFirst({
      where: {
        cashierId: req.user!.userId,
        status: ShiftStatus.OPEN,
      },
      include: {
        _count: { select: { sales: true, expenses: true } },
      },
    });

    if (!activeShift) {
      res.status(404).json({ error: 'No active open shift found' });
      return;
    }

    res.json(activeShift);
  } catch (error) {
    console.error('Fetch current shift error:', error);
    res.status(500).json({ error: 'Failed to check active shift' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/shifts/open - Start a new shift with an opening cash float
// ---------------------------------------------------------------------------
router.post('/open', async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { openingFloat } = req.body;
    const cashierId = req.user!.userId;

    // Prevent opening two shifts simultaneously
    const existingOpen = await prisma.shift.findFirst({
      where: { cashierId, status: ShiftStatus.OPEN },
    });

    if (existingOpen) {
      res.status(409).json({
        error: 'You already have an open shift',
        shift: existingOpen,
      });
      return;
    }

    const shift = await prisma.shift.create({
      data: {
        cashierId,
        openingFloat: Number(openingFloat) || 0,
        status: ShiftStatus.OPEN,
      },
    });

    res.status(201).json({ message: 'Shift opened successfully', shift });
  } catch (error) {
    console.error('Open shift error:', error);
    res.status(500).json({ error: 'Failed to open shift' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/shifts/close - Reconcile drawer counts & submit for owner approval
// ---------------------------------------------------------------------------
router.post('/close', async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { reportedCash, reportedMobile } = req.body;

    if (reportedCash === undefined || reportedMobile === undefined) {
      res.status(400).json({ error: 'reportedCash and reportedMobile counts are required' });
      return;
    }

    const activeShift = await prisma.shift.findFirst({
      where: {
        cashierId: req.user!.userId,
        status: ShiftStatus.OPEN,
      },
      include: {
        sales: true,
        expenses: true,
      },
    });

    if (!activeShift) {
      res.status(404).json({ error: 'No open shift to close' });
      return;
    }

    // Calculate system totals from all sales & expenses in this shift
    let netCashFromSales = 0;
    let mobileFromSales = 0;
    let totalRevenue = 0;
    let totalCost = 0;

    for (const sale of activeShift.sales) {
      totalRevenue += Number(sale.totalAmount);
      totalCost += Number(sale.costTotal);

      if (sale.paymentType === PaymentType.CASH) {
        netCashFromSales += Number(sale.totalAmount);
      } else if (sale.paymentType === PaymentType.MOBILE_MONEY) {
        mobileFromSales += Number(sale.totalAmount);
      } else if (sale.paymentType === PaymentType.SPLIT) {
        netCashFromSales += Number(sale.cashTendered) - Number(sale.changeReturned);
        mobileFromSales += Number(sale.mobileTendered);
      }
    }

    const totalPettyCash = activeShift.expenses.reduce(
      (sum, exp) => sum + Number(exp.amount),
      0
    );

    const expectedCash = Number(activeShift.openingFloat) + netCashFromSales - totalPettyCash;
    const expectedMobile = mobileFromSales;

    const totalReported = Number(reportedCash) + Number(reportedMobile);
    const totalExpected = expectedCash + expectedMobile;
    const discrepancy = totalReported - totalExpected;
    const calculatedProfit = totalRevenue - totalCost - totalPettyCash;

    const closedShift = await prisma.shift.update({
      where: { id: activeShift.id },
      data: {
        closedAt: new Date(),
        status: ShiftStatus.PENDING_APPROVAL,
        reportedCash: Number(reportedCash),
        reportedMobile: Number(reportedMobile),
        expectedCash,
        expectedMobile,
        totalPettyCash,
        discrepancy,
        calculatedProfit,
      },
    });

    res.json({
      message: 'Shift closed and submitted for owner approval',
      shift: closedShift,
    });
  } catch (error) {
    console.error('Close shift error:', error);
    res.status(500).json({ error: 'Failed to close shift' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/shifts/:id/approve - Owner sign-off on a closed shift
// ---------------------------------------------------------------------------
router.patch('/:id/approve', requireRole(Role.OWNER), async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string;

    const shift = await prisma.shift.findUnique({ where: { id } });

    if (!shift) {
      res.status(404).json({ error: 'Shift not found' });
      return;
    }

    if (shift.status !== ShiftStatus.PENDING_APPROVAL) {
      res.status(400).json({
        error: `Cannot approve shift in '${shift.status}' state. Only PENDING_APPROVAL shifts can be approved.`,
      });
      return;
    }

    const approvedShift = await prisma.shift.update({
      where: { id },
      data: { status: ShiftStatus.APPROVED },
    });

    res.json({
      message: 'Shift reconciled and approved',
      shift: approvedShift,
    });
  } catch (error) {
    console.error('Approve shift error:', error);
    res.status(500).json({ error: 'Failed to approve shift' });
  }
});

export default router;

