import express from "express";
import reconciliationRoutes from "../modules/reconciliation/reconciliation.routes";
import riskRoutes from "../modules/risk/risk.routes";
import statementRoutes from "../modules/statement/statement.routes";
import transfersRoutes from "../modules/transfers/transfers.routes";
import usersRoutes from "../modules/users/users.routes";
import walletsRoutes from "../modules/wallets/wallets.routes";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { requestId } from "./middleware/requestId";

export function createApp(): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(requestId);

  app.get("/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.use("/users", usersRoutes);
  app.use("/users", statementRoutes);
  app.use("/wallets", walletsRoutes);
  app.use("/transfers", transfersRoutes);
  app.use("/admin", riskRoutes);
  app.use("/admin", reconciliationRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

export const app = createApp();
