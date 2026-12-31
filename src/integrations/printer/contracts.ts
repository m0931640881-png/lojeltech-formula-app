import type { PrintJob, Recipe } from "../../domain/model";

export type PrinterTransport = "usb" | "bluetooth-spp" | "tcp";
export type PrinterProtocol = "escpos" | "tspl" | "cpcl";
export interface PrinterProfile {
  id: string;
  label: string;
  protocol: PrinterProtocol;
  transport: PrinterTransport;
  address?: string;
  port?: number;
  rasterChinese: boolean;
  enabled: boolean;
}

export interface PrinterDriver {
  connect(profile: PrinterProfile): Promise<void>;
  print(profile: PrinterProfile, bytes: Uint8Array): Promise<void>;
  disconnect(profile: PrinterProfile): Promise<void>;
}

// The preview adapter intentionally records a queue item only. It does not claim that a
// USB, Bluetooth or network printer has been paired or that a physical print occurred.
export interface PrinterQueueAdapter {
  enqueue(job: PrintJob, recipe: Recipe): Promise<void>;
}

export function escPosRecipePreamble(): Uint8Array {
  return Uint8Array.from([0x1b, 0x40]); // ESC @ initialize; text rasterization/Big5 follows in native driver.
}

export function tsplLabelPreamble(): string {
  return ["SIZE 100 mm, 150 mm", "GAP 2 mm, 0 mm", "DIRECTION 1", "CLS"].join("\r\n") + "\r\n";
}

export function tsplLabelPrint(): string {
  return "PRINT 1,1\r\n";
}
