import {Router, Response} from 'express';
import {ShiftStatus, PaymentType} from '@prisma/client';
import prisma from '../prisma';
import { authenticate, AuthenticatedRequest } from '../middleware/auth';

const router = Router();
router.use(authenticate);


// POST /api/expenses - Log mid shift petty cash payout from drawer


router.post('/', async(req: AuthenticatedRequest, res:Response): Promise<void> => {
  try {
    const { amount, category, reason, receiptRef } = req.body;
    const cashierId = req.user!.userId;

    const numericAmount = Number(amount);

    if(!numericAmount || Number.isNaN(numericAmount) || numericAmount <=0 ){
      res.status(400).json({error: 'Positive expense amount is required'});
      return;
    }

    if(!category || typeof category !== 'string' || !category.trim()) {
      res.status(400).json({ error: 'Expense category is required (Delivery, Tokens)'});
      return;
    }

    if(!reason || typeof reason !== 'string' || !reason.trim()){
      res.status(400).json({error: 'Detailed reason for petty cash payout is required'});
      return;
    }

    // Verify if user has an open shift and check available drawer cash

    const activeShift = await prisma.shift.findFirst({
      where: {
        cashierId,
        status: ShiftStatus.OPEN,
      },
      include: {
        sales:true,
        expenses: true,
      },
    });

    if(!activeShift){
      res.status(403).json({error: 'Cannot log petty cash expense: no active OPEN shift found'})
      return;
    }
    
    //compute current cash available in drawer
    let netCashSales = 0;
    for(const sale of activeShift.sales){
      if(sale.paymentType === PaymentType.CASH){
        netCashSales += Number(sale.totalAmount);
      }
      else if(sale.paymentType === PaymentType.SPLIT){
        netCashSales += Number(sale.cashTendered) - Number(sale.changeReturned); 
      }
    }
    const priorExpenses = activeShift.expenses.reduce(
      (sum,exp) => sum + Number(exp.amount),0
    );
    const availableDrawerCash = Number(activeShift.openingFloat) + netCashSales - priorExpenses;

    if (numericAmount > availableDrawerCash){
      res.status(400).json({
        error: `Insufficient drawer cash: Cash available KES ${availableDrawerCash.toFixed(2)}, requested KES ${numericAmount.toFixed(2)}`
      });
      return;
    }

    const expense = await prisma.pettyCashExpense.create({
      data: {
        shiftId: activeShift.id,
        cashierId,
        amount: numericAmount,
        category: category.trim().toUpperCase(),
        reason: reason.trim(),
        receiptRef: receiptRef ? String(receiptRef).trim() : null,
      },
      include: {
        cashier: { select:{ fullName: true, username: true}},
      },
    });


    res.status(201).json({
      message: 'Petty cash expense recorded successfully',
      expense,
    });
  }
  catch(error){
    console.error('Create petty cash expense error:',error);
    res.status(500).json({
      error: 'Failed to record petty cash expense'
    });
  }
});


// GET /api/expenses - List petty cash expenses

router.get('/', async (req:AuthenticatedRequest, res:Response): Promise<void> =>{
  try{
    const shiftId = req.query.shiftId as string | undefined;
  
    const expenses = await prisma.pettyCashExpense.findMany({
      where: shiftId ? {shiftId} : undefined,
      include: {
        cashier: {select: { fullName: true, username: true}},
      },
      orderBy: { createdAt: 'desc'},
      take: 50,
    });
    
    res.json({count: expenses.length, expenses});
  }
  catch(error){
    console.error('Fetch expenses error:',error);
    res.status(500).json({error: 'Failed to retrieve petty cash expenses'});
  }
});

export default router;