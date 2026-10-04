import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../prisma';
import { Role } from '@prisma/client';
import { TokenPayload } from '../middleware/auth';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'prime_liquor_pos_fallback_secret';

// POST /api/auth/login
router.post('/login', async (req: Request, res: Response): Promise<void> => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { username: username.toLowerCase().trim() },
    });

    if (!user) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const payload: TokenPayload = {
      userId: user.id,
      username: user.username,
      role: user.role,
    };

    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '24h' });

    res.json({
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
      },
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error during login' });
  }
});

// POST /api/auth/verify-pin (Owner override for voids/cancellations)
router.post('/verify-pin', async (req: Request, res: Response): Promise<void> => {
  try {
    const { pin } = req.body;

    if (!pin || typeof pin !== 'string') {
      res.status(400).json({ error: '4-digit approval PIN is required' });
      return;
    }

    const ownerWithPin = await prisma.user.findFirst({
      where: {
        role: Role.OWNER,
        approvalPin: pin.trim(),
      },
      select: {
        id: true,
        fullName: true,
        username: true,
      },
    });

    if (!ownerWithPin) {
      res.status(403).json({ 
        authorized: false, 
        error: 'Invalid owner approval PIN' 
      });
      return;
    }

    res.json({
      authorized: true,
      message: 'Action authorized by owner',
      approvedBy: {
        id: ownerWithPin.id,
        fullName: ownerWithPin.fullName,
      },
    });
  } catch (error) {
    console.error('PIN verification error:', error);
    res.status(500).json({ error: 'Internal server error during PIN check' });
  }
});

export default router;
