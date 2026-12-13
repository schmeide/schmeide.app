import { TRPCError } from "@trpc/server";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { callerOf, NOT_IN_A_BUSINESS, SIGN_IN_FIRST, type AppContext } from "./router.ts";
import { exportAppDatabaseZip, exportAppTableCsv, findAppDataProject } from "./services/appData.ts";
import { BadInputError, BUSINESS_SUSPENDED, NotFoundError } from "./services/errors.ts";

export const DATA_CSV_EXPORT_PATH = "/projects/:id/data/:table.csv";
export const DATA_ZIP_EXPORT_PATH = "/projects/:id/data.zip";

const failure = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.status(status).send({ error: { code, message } });

const authenticate = async (context: AppContext, request: FastifyRequest, reply: FastifyReply) => {
  const caller = await callerOf(context, fromNodeHeaders(request.headers)).catch(
    (error: unknown) => {
      if (error instanceof TRPCError && error.code === "FORBIDDEN") return "forbidden" as const;
      if (error instanceof TRPCError && error.code === "PRECONDITION_FAILED")
        return "suspended" as const;
      throw error;
    }
  );
  if (!caller) {
    failure(reply, 401, "unauthorized", SIGN_IN_FIRST);
    return null;
  }
  if (caller === "forbidden") {
    failure(reply, 403, "forbidden", NOT_IN_A_BUSINESS);
    return null;
  }
  if (caller === "suspended") {
    failure(reply, 403, "suspended", BUSINESS_SUSPENDED);
    return null;
  }
  return caller;
};

const parseProjectId = (raw: string, reply: FastifyReply): number | null => {
  const projectId = Number(raw);
  if (!Number.isSafeInteger(projectId) || projectId < 1) {
    failure(reply, 404, "not_found", `Project ${raw} not found`);
    return null;
  }
  return projectId;
};

export const registerDataExport = (app: FastifyInstance, context: AppContext): void => {
  app.get<{ Params: { id: string; table: string } }>(
    DATA_CSV_EXPORT_PATH,
    async (request, reply) => {
      const caller = await authenticate(context, request, reply);
      if (!caller) return reply;
      const projectId = parseProjectId(request.params.id, reply);
      if (projectId === null) return reply;

      try {
        const project = await findAppDataProject(context.db, caller.tenantId, projectId);
        const exported = await exportAppTableCsv(
          context.db,
          context.appDbConnector,
          project,
          caller.person.id,
          request.params.table
        );
        return reply
          .status(200)
          .header("content-type", "text/csv; charset=utf-8")
          .header("content-disposition", `attachment; filename="${exported.filename}"`)
          .header("x-content-type-options", "nosniff")
          .send(exported.bytes);
      } catch (error) {
        if (error instanceof NotFoundError) {
          return failure(reply, 404, "not_found", error.message);
        }
        if (error instanceof BadInputError) {
          return failure(reply, 400, "bad_request", error.message);
        }
        return failure(
          reply,
          500,
          "failed",
          "Could not prepare your spreadsheet download. Try again in a moment."
        );
      }
    }
  );

  app.get<{ Params: { id: string } }>(DATA_ZIP_EXPORT_PATH, async (request, reply) => {
    const caller = await authenticate(context, request, reply);
    if (!caller) return reply;
    const projectId = parseProjectId(request.params.id, reply);
    if (projectId === null) return reply;

    try {
      const project = await findAppDataProject(context.db, caller.tenantId, projectId);
      const archive = await exportAppDatabaseZip(
        context.db,
        context.appDbConnector,
        project,
        caller.person.id
      );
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
      if (error instanceof BadInputError) {
        return failure(reply, 400, "bad_request", error.message);
      }
      return failure(
        reply,
        500,
        "failed",
        "Could not prepare your data download. Try again in a moment."
      );
    }
  });
};
