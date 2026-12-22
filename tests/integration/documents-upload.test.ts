import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { prisma } from "../../src/lib/prisma";
import { queueDocumentForProcessing } from "../../src/queues/document.queue";
import { resetDatabase } from "../helpers/setup";
import { createAndLogin, bearer } from "../helpers/auth";

let owner: string;
let ownerId: string;
let viewer: string;

beforeEach(async () => {
  await resetDatabase();
  owner = (await createAndLogin("owner@example.com")).accessToken;
  ownerId = (await prisma.user.findUniqueOrThrow({ where: { email: "owner@example.com" } })).id;
  viewer = (await createAndLogin("viewer@example.com", "viewer")).accessToken;
  vi.mocked(queueDocumentForProcessing).mockClear();
});

const upload = (token: string, body: object) =>
  request(app).post("/api/v1/documents").set(bearer(token)).send(body);

describe("document upload", () => {
  it("answers 202 with the pending document, its filename and the job id", async () => {
    const res = await upload(owner, { title: "My First Doc", content: "Hello world" });
    expect(res.status).toBe(202);
    expect(res.body.data.jobId).toBe("test-job-id");
    expect(res.body.data.document).toMatchObject({
      title: "My First Doc",
      filename: "my-first-doc",
      status: "pending",
      chunkCount: 0,
    });
  });

  it("queues exactly one processing job for the new document", async () => {
    const res = await upload(owner, { title: "Queued", content: "Hello" });
    expect(queueDocumentForProcessing).toHaveBeenCalledTimes(1);
    expect(queueDocumentForProcessing).toHaveBeenCalledWith(res.body.data.document.id, ownerId);
  });

  it("reports an unconfirmed enqueue and retains a recoverable pending record", async () => {
    vi.mocked(queueDocumentForProcessing).mockRejectedValueOnce(new Error("offline"));
    const res = await upload(owner, { title: "Pending", content: "text" });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("QUEUE_UNAVAILABLE");
    expect(await prisma.document.findUnique({ where: { id: res.body.error.details.documentId } }))
      .toMatchObject({ status: "pending", userId: ownerId });
  });

  it("reuses an upload after a lost enqueue reply and rejects a changed payload", async () => {
    const send = (content: string) => request(app).post("/api/v1/documents")
      .set(bearer(owner)).set("Idempotency-Key", "upload-001").send({ title: "Retry", content });
    vi.mocked(queueDocumentForProcessing).mockRejectedValueOnce(new Error("offline"));
    const first = await send("one").expect(503);
    const replay = await send("one").expect(202);
    expect(replay.body.data.document.id).toBe(first.body.error.details.documentId);
    await request(app).get("/api/v1/documents/" + replay.body.data.document.id).set(bearer(owner)).expect(200);
    await send("two").expect(409);
    expect(await prisma.document.count({ where: { userId: ownerId } })).toBe(1);
    expect(queueDocumentForProcessing).toHaveBeenCalledOnce();
  });

  it("queues nothing for invalid input or a missing permission", async () => {
    expect((await upload(owner, {})).status).toBe(400);
    expect((await upload(viewer, { title: "x", content: "y" })).status).toBe(403);
    expect(queueDocumentForProcessing).not.toHaveBeenCalled();
  });
});
