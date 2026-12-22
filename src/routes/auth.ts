import { Router } from "express";
import * as authService from "../services/auth.service";
import { validate } from "../middleware/validate";
import { noStore } from "../middleware/cacheControl";
import { authenticate } from "../middleware/auth";
import { getUserPermissions } from "../services/user.service";
import { authorizeReviewer } from "../services/review.service";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { aiAccess } from "../ai/access";
import { config } from "../lib/config";
import { apiLimiter, authLimiter, refreshLimiter, logoutLimiter } from "../middleware/rateLimit";
import {
  registerSchema,
  loginSchema,
  refreshSchema,
} from "../validators/auth.validator";

const router = Router();

router.use(noStore);

/**
 * @swagger
 * /auth/permissions:
 *   get:
 *     summary: Read my effective permissions and demonstration access
 *     tags: [Authentication]
 *     responses:
 *       200:
 *         description: Current permission names, reviewer capability and AI access
 *       401:
 *         description: Authentication required
 */
router.get("/permissions",authenticate,apiLimiter,async(req,res)=>{
  const id=req.user!.id;
  const permissions=[...await getUserPermissions(id)].sort();
  let reviewer=true;
  try { await authorizeReviewer(prisma,id); }
  catch(error) {
    if(!(error instanceof AppError) || error.code!=="FORBIDDEN") throw error;
    reviewer=false;
  }
  res.json({success:true,data:{permissions,reviewer,aiAccess:aiAccess(id),
    ...(!config.RESEARCH_ENABLED && {researchEnabled:false})}});
});

/**
 * @swagger
 * /auth/register:
 *   post:
 *     summary: Register a new user
 *     tags: [Authentication]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: student@example.com
 *               password:
 *                 type: string
 *                 minLength: 8
 *                 example: MyPassword123
 *     responses:
 *       201:
 *         description: User created successfully
 *       400:
 *         description: Validation error
 *       409:
 *         description: Email already registered
 */
router.post("/register", authLimiter, validate(registerSchema), async (req, res, next) => {
  try {
    const user = await authService.register(req.body);
    res.status(201).json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /auth/login:
 *   post:
 *     summary: Login and receive access and refresh tokens
 *     tags: [Authentication]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: student@example.com
 *               password:
 *                 type: string
 *                 example: MyPassword123
 *     responses:
 *       200:
 *         description: Access token and refresh token
 *       400:
 *         description: Validation error
 *       401:
 *         description: Invalid credentials
 */
router.post("/login", authLimiter, validate(loginSchema), async (req, res, next) => {
  try {
    const result = await authService.login({
      ...req.body,
      deviceInfo: req.headers["user-agent"],
      ip: req.ip,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /auth/refresh:
 *   post:
 *     summary: Rotate the refresh token and receive new tokens
 *     tags: [Authentication]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [refreshToken]
 *             properties:
 *               refreshToken:
 *                 type: string
 *     responses:
 *       200:
 *         description: New access token and refresh token
 *       400:
 *         description: Validation error
 *       401:
 *         description: Refresh token invalid, expired or revoked
 */
router.post("/refresh", refreshLimiter, validate(refreshSchema), async (req, res, next) => {
  try {
    const result = await authService.refresh(req.body.refreshToken);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /auth/logout:
 *   post:
 *     summary: Revoke a refresh token
 *     tags: [Authentication]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [refreshToken]
 *             properties:
 *               refreshToken:
 *                 type: string
 *     responses:
 *       200:
 *         description: Logged out
 */
router.post("/logout", logoutLimiter, validate(refreshSchema), async (req, res, next) => {
  try {
    await authService.logout(req.body.refreshToken);
    res.json({ message: "Logged out" });
  } catch (error) {
    next(error);
  }
});

export default router;
