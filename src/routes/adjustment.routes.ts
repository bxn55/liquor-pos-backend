import { Router , Response} from 'express';
import { AdjustmentReason , Role } from '@prisma/client';
import prisma from '../prisma';
import { authenticate, AuthenticatedRequest } from '../middleware/auth';


const router = Router();
router.use(authenticate);

// POST /api/adjustments - Record stock write-off, breakage or correction

router.post('/', async(req:AuthenticatedRequest,res:Response): Promise<void> =>{
    try{
        const{
            productId,
            quantity,
            reason,
            receiptRef,
            approvalPin,
        } = req.body as {
            productId: string;
            quantity: number;
            reason: AdjustmentReason;
            receiptRef?: string;
            approvalPin?: string;
        };
    

        const userId = req.user!.userId;
        const isOwner = req.user!.role === Role.OWNER;

        // Input Validation
        
        if(!productId || typeof productId !== 'string' || !productId.trim()){
            res.status(400).json({error: `ProductId is required`});
            return;
        }

        const qtyDelta = Number(quantity);
        if(!qtyDelta || !Number.isInteger(qtyDelta) || qtyDelta === 0){
            res.status(400).json({error:`Quantity must be a non zero integer (negative for breakage and positive for addition)`});
            return;
        }

        if(!reason || !Object.values(AdjustmentReason).includes(reason)){
            res.status(400).json({error: `Valid reason required (${Object.values(AdjustmentReason).join(', ')})`});
            return;
        }
        
        // Enforce signs (positive or negative ) per adjustment reason

        const outboundReasons: AdjustmentReason[] = [
            AdjustmentReason.DAMAGE_BREAKAGE,
            AdjustmentReason.SUPPLIER_RETURN,
        ];

        if (outboundReasons.includes(reason) && qtyDelta > 0){
            res.status(400).json({error: `${reason} requires a negative quantity (eg -1)`});
            return;
        }
        
        if(reason === AdjustmentReason.SUPPLIER_RESTOCK && qtyDelta < 0 ){
            res.status(400).json({error: `Restock from supplier requires a positive quantity`});
            return;
        }

        // authorization check allowing only owner to directly modify values while cashier requires an approval pin
        let approvedByPin = false;

        if(!isOwner){
            if(!approvalPin || typeof approvalPin !=='string'){
                res.status(403).json({
                    error: 'Owner approval pin required for stock adjustment'
                });
                return;
            }
            
            const authorizingOwner = await prisma.user.findFirst({
                where: {
                    role: Role.OWNER,
                    approvalPin: approvalPin.trim(),
                },
                select: {id: true},
            });

            if(!authorizingOwner){
                res.status(403).json({
                    error:'Invalid owner approval pin for stock adjustment'
                });
                return;
            }
            approvedByPin = true;
        }
        
        // Verify stock floor, update profuct and log stock adjustment
        const result = await prisma.$transaction(async(tx) => {
            const product = await tx.product.findUnique({
                where: {id: productId.trim()},
            });
        
            if (!product){
                throw new Error(`Product not found: ${productId}`);
            }

            const newStock = product.stockQuantity + qtyDelta;
            if(newStock < 0 ) {
                throw new Error(`Adjustments would result in negative stock for ${product.name} (current: ${product.stockQuantity}, delta: ${qtyDelta})`);
            }

            const updatedProduct = await tx.product.update({
                where: { id: product.id},
                data: { stockQuantity: newStock},
                select: {
                    id: true,
                    name: true,
                    barcode: true,
                    stockQuantity: true,
                },
            });

            const adjustment = await tx.stockAdjustment.create({
                data: {
                    productId: product.id,
                    cashierId: userId,
                    quantity: qtyDelta,
                    reason,
                    receiptRef: receiptRef ? String(receiptRef).trim() : null,
                    approvedByPin,   
                },
                include: {
                    product: { select: { name: true, barcode: true}},
                    cashier: { select: {fullName: true, username: true, role: true}},
                },
            });

            return { adjustment, product: updatedProduct };
        });

        res.status(201).json({
            message: 'Stock adjustment recorded successfully',
            adjustment: result.adjustment,
            updatedProduct: result.product,
        });
   
    } catch(error: unknown) {
        const message = error instanceof Error ? error.message : 'Failed to record stock adjustment';
        if (message.includes('not found') || message.includes('negative stock')){
            res.status(400).json({error: message})
            return;
        }

        console.error('Stock adjustment error:', error);
        res.status(500).json({ error: 'Failed to record stock adjustment'});
    }
});


// GET /api/adjustments - Lists stock adjustments 

router.get('/', async(req: AuthenticatedRequest, res: Response): Promise<void> => {
    try{
        const productId = req.query.productId as string | undefined;
        const reason = req.query.reason as AdjustmentReason | undefined

        if(reason && !Object.values(AdjustmentReason).includes(reason)){
            res.status(400).json({
                error:`Invalid AdjustmentReason filter`
            })
            return;
        }
        
        const adjustments = await prisma.stockAdjustment.findMany({
            where: {
                ...(productId ? {productId} : {}),
                ...(reason ? {reason} : {}),
            },
            include: {
                product: { select: { name: true, barcode: true}},
                cashier: { select: { fullName: true, username: true, role: true}},
            },
            orderBy: { createdAt: 'desc'},
            take: 50,
        });

        res.json({ count: adjustments.length, adjustments});

    }catch(error){
        console.error('Fetch adjustments error',error);
        res.status(500).json({error: "Failed to retrieve stock adjustments"});
    }
});

export default router;