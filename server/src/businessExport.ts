import { TRPCError } from "@trpc/server";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply } from "fastify";
import { callerOf, NOT_IN_A_BUSINESS, SIGN_IN_FIRST, type AppContext } from "./router.ts";
import { exportBusinessArchive } from "./services/businessClose.ts";
import { roleIn } from "./services/businesses.ts";
import { BUSINESS_SUSPENDED, NotFoundError } from "./services/errors.ts";

export const BUSINESS_EXPORT_PATH = "/business/export.zip";

const failure = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.status(status).send({ error: { code, message } });

export const registerBusinessExport = (app: FastifyInstance, context: AppContext): void => {
  app.get(BUSINESS_EXPORT_PATH, async (request, reply) => {
    const caller = await callerOf(context, fromNodeHeaders(request.headers)).catch(
      (error: unknown) => {
        if (error instanceof TRPCError && error.code === "FORBIDDEN") return "forbidden" as const;
        if (error instanceof TRPCError && error.code === "PRECONDITION_FAILED")
          return "suspended" as const;
        throw error;
      }
    );
    if (!caller) return failure(reply, 401, "unauthorized", SIGN_IN_FIRST);
    if (caller === "forbidden") return failure(reply, 403, "forbidden", NOT_IN_A_BUSINESS);
    if (caller === "suspended") return failure(reply, 403, "suspended", BUSINESS_SUSPENDED);

    const role = await roleIn(context.db, caller.tenantId, caller.person.id);
    if (role !== "owner") {
      return failure(
        reply,
        403,
        "forbidden",
        "Only an owner of this business can download everything it owns."
      );
    }

    try {
      const archive = await exportBusinessArchive(context.db, caller.tenantId, caller.person.id, {
        dataDir: context.dataDir,
        forgejo: context.forgejo,
        appDbConnector: context.appDbConnector,
      });
      return reply
        .status(200)
        .header("content-type", "application/zip")
        .header("content-disposition", `attachment; filename="${archive.filename}"`)
        .header("x-content-type-options", "nosniff")
        .send(archive.bytes);
    } catch (error) {
      if (error instanceof NotFoundError) {
        return failure(reply, 404, "not_found", error.message);
      }
      return failure(
        reply,
        500,
        "failed",
        "Could not prepare your business download. Try again in a moment."
      );
    }
  });
};
