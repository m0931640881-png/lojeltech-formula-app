import type { PrintJob } from "../../domain/model";

export interface LanHostStatus {
  hostMode: "standalone" | "lan-client" | "preview-unavailable";
  baseUrl?: string;
  port: number;
  pairedClients: number;
}

export interface LanPrintRequest {
  job: Omit<PrintJob, "id" | "status" | "stockTransactionIds">;
  clientName: string;
}

/** Contract for a later Android foreground service. It is intentionally not an embedded HTTP server. */
export interface LanHostAdapter {
  status(): Promise<LanHostStatus>;
  submitPrint(request: LanPrintRequest): Promise<{ queued: boolean; jobId: string }>;
  stop(): Promise<void>;
}

export const LAN_HOST_PORT = 8080;
export const LAN_ROUTE_CONTRACT = ["GET /api/health", "GET /api/recipes", "POST /api/print-jobs"] as const;
