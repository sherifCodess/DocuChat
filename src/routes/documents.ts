import { Router } from "express";
import { parseUpload, uploadCapacity } from "../middleware/upload";
import * as documentService from "../services/document.service";
import { authenticate } from "../middleware/auth";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validate";
import { etag } from "../middleware/etag";
import { privateNoCache } from "../middleware/cacheControl";
import { apiLimiter, uploadLimiter } from "../middleware/rateLimit";
import { trackSuspiciousActivity } from "../middleware/suspiciousActivity";
import {
  createDocumentSchema,
  listDocumentsSchema,
  documentParamsSchema,
} from "../validators/document.validator";

const router = Router();

router.use(authenticate, apiLimiter, privateNoCache);

/**
 * @swagger
 * /documents/upload:
 *   post:
 *     summary: Upload a PDF, TXT or Markdown document for asynchronous extraction
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         schema: { type: string, maxLength: 128 }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file]
 *             properties:
 *               file: { type: string, format: binary }
 *     responses:
 *       202: { description: Accepted for processing }
 *       409: { description: Idempotency conflict }
 *       413: { description: File too large }
 *       415: { description: Unsupported format }
 */
router.post("/upload", uploadLimiter, requirePermission("documents:create"), uploadCapacity, async (req, res) => {
  const file = await parseUpload(req);
  const result = await documentService.createDocument(req.user!.id,
    { title: file.filename, content: "" }, req.get("Idempotency-Key"), file, req.get("X-DocuChat-Demo")==="synthetic");
  res.status(202).json({ success: true, data: result });
});

/**
 * @swagger
 * /documents:
 *   get:
 *     summary: List user's documents
 *     description: Requires the documents:read permission. Soft-deleted documents are never listed.
 *     tags: [Documents]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [pending, processing, ready, failed]
 *       - in: query
 *         name: search
 *         description: Matches document titles
 *         schema:
 *           type: string
 *           maxLength: 200
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [createdAt, title, chunkCount]
 *           default: createdAt
 *       - in: query
 *         name: sortOrder
 *         schema:
 *           type: string
 *           enum: [asc, desc]
 *           default: desc
 *     responses:
 *       200:
 *         description: List of documents (without content), with pagination meta
 *       400:
 *         description: Validation error
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Missing the documents:read permission
 */
router.get(
  "/",
  requirePermission("documents:read"),
  validate(listDocumentsSchema),
  async (req, res, next) => {
    try {
      const query = req.query as unknown as {
        page: number;
        limit: number;
        status?: string;
        search?: string;
        sortBy: "createdAt" | "title" | "chunkCount";
        sortOrder: "asc" | "desc";
      };
      const { data, meta } = await documentService.listDocuments(
        req.user!.id,
        query,
      );
      res.json({ success: true, data, meta });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * @swagger
 * /documents:
 *   post:
 *     summary: Create a document
 *     description: Requires the documents:create permission.
 *     tags: [Documents]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title, content]
 *             properties:
 *               title:
 *                 type: string
 *                 maxLength: 500
 *               content:
 *                 type: string
 *     responses:
 *       202:
 *         description: Document accepted and queued for background processing
 *       400:
 *         description: Validation error
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Missing the documents:create permission
 */
router.post(
  "/",
  uploadLimiter,
  requirePermission("documents:create"),
  validate(createDocumentSchema),
  async (req, res, next) => {
    try {
      const result = await documentService.createDocument(req.user!.id, req.body, req.get("Idempotency-Key"), undefined, req.get("X-DocuChat-Demo")==="synthetic");
      // 202 Accepted: the document exists but is not ready yet
      res.status(202).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * @swagger
 * /documents/{id}:
 *   get:
 *     summary: Get a document by ID
 *     description: Requires the documents:read permission. You can only see your own documents; admins can see all.
 *     tags: [Documents]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: The document
 *       400:
 *         description: Invalid document ID
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Missing the documents:read permission
 *       404:
 *         description: Not found, or not visible to the user
 */
router.get(
  "/:id",
  requirePermission("documents:read"),
  validate(documentParamsSchema),
  trackSuspiciousActivity,
  etag,
  async (req, res, next) => {
    try {
      const doc = await documentService.getDocument(
        req.user!.id,
        req.params.id as string,
      );
      res.json({ success: true, data: doc });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * @swagger
 * /documents/{id}:
 *   delete:
 *     summary: Delete a document (soft delete, admin only)
 *     description: Requires the documents:delete permission, which only admins have. Admins can delete any document. The row is kept, with deletedAt and deletedBy set.
 *     tags: [Documents]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Document deleted
 *       400:
 *         description: Invalid document ID
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Missing the documents:delete permission
 *       404:
 *         description: Not found, or already deleted
 */
router.delete(
  "/:id",
  requirePermission("documents:delete"),
  validate(documentParamsSchema),
  async (req, res, next) => {
    try {
      const id = req.params.id as string;
      await documentService.deleteDocument(id, req.user!.id);
      res.json({ success: true, data: { id } });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * @swagger
 * /documents/{id}/processing-status:
 *   get:
 *     summary: Get a document's processing status and progress
 *     description: Requires the documents:read permission. Owner only. Progress is a percentage while a job is waiting or running, otherwise null.
 *     tags: [Documents]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: status, error and progress
 *       400:
 *         description: Invalid document ID
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Missing the documents:read permission
 *       404:
 *         description: Not found, deleted, or not owned by the user
 */
router.get(
  "/:id/processing-status",
  requirePermission("documents:read"),
  validate(documentParamsSchema),
  async (req, res, next) => {
    try {
      const data = await documentService.getProcessingStatus(
        req.user!.id,
        req.params.id as string,
      );
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
