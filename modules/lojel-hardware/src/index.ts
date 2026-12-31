import { NativeModulesProxy, requireNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

export type Transport = 'bluetooth' | 'tcp' | 'usb';
export type PrinterProfile = 'tspl-label' | 'escpos-80mm';
export interface PairedBluetoothDevice { name: string; address: string }
export interface UsbHostDevice { deviceId: number; vendorId: number; productId: number; name: string; hasPermission: boolean }
export interface LanHostStatus { running: boolean; port: 8787; ips: string[]; token?: string; qrUrl?: string }
export interface SendOptions {
  transport: Transport;
  payload: string; // base64 encoded raw bytes
  address?: string; // paired Bluetooth MAC
  host?: string; // RFC1918 IPv4 only
  port?: number;
  deviceId?: number;
  timeoutMs?: number;
}
export interface PrintJobRequest {
  kind: 'recipe' | 'label';
  profile: PrinterProfile;
  text: string;
  lines?: string[];
  labelFields?: Record<string, string>;
  transport: Transport;
  address?: string;
  host?: string;
  port?: number;
  deviceId?: number;
  timeoutMs?: number;
  bitmapWidth?: number;
}

const unsupported = () => new Error('LOJEL hardware is Android-only. Use a custom Android development/release build; Expo Go and Web are unsupported.');
const native = () => {
  if (Platform.OS !== 'android') throw unsupported();
  let module = NativeModulesProxy.LojelHardware;
  if (!module) {
    try { module = requireNativeModule('LojelHardware'); }
    catch { throw new Error('LOJEL hardware native module is not linked. Rebuild the Android app after prebuild/autolinking.'); }
  }
  return module as {
    getPairedBluetoothDevices(): Promise<PairedBluetoothDevice[]>;
    listUsbDevices(): Promise<UsbHostDevice[]>;
    requestUsbPermission(deviceId: number): Promise<boolean>;
    send(options: SendOptions): Promise<{ sentBytes: number; note: string }>;
    startLanHost(): Promise<LanHostStatus>;
    stopLanHost(): Promise<LanHostStatus>;
    getLanHostStatus(): Promise<LanHostStatus>;
    submitPrintJob(request: PrintJobRequest): Promise<Record<string, unknown>>;
  };
};

export const LojelHardware = {
  getPairedBluetoothDevices: () => native().getPairedBluetoothDevices(),
  listUsbDevices: () => native().listUsbDevices(),
  requestUsbPermission: (deviceId: number) => native().requestUsbPermission(deviceId),
  send: (options: SendOptions) => native().send(options),
  startLanHost: () => native().startLanHost(),
  stopLanHost: () => native().stopLanHost(),
  getLanHostStatus: () => native().getLanHostStatus(),
  submitPrintJob: (request: PrintJobRequest) => native().submitPrintJob(request),
};

export const SPP_UUID = '00001101-0000-1000-8000-00805F9B34FB';
export const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

/** TSPL 100×150 mm, 3 mm gap. Pixels are packed MSB-first, black=1. */
export function buildTsplLabel(bitmap: Uint8Array, widthBytes: number, height: number): Uint8Array {
  if (!Number.isInteger(widthBytes) || widthBytes < 1 || !Number.isInteger(height) || height < 1 || bitmap.length !== widthBytes * height) {
    throw new Error('Invalid TSPL bitmap dimensions or byte length.');
  }
  const ascii = (value: string) => Uint8Array.from(value, (char) => char.charCodeAt(0) & 0x7f);
  const prefix = ascii(`SIZE 100 mm, 150 mm\r\nGAP 3 mm,0 mm\r\nCLS\r\nBITMAP 0,0,${widthBytes},${height},0,`);
  const suffix = ascii('\r\nPRINT 1,1\r\n');
  const result = new Uint8Array(prefix.length + bitmap.length + suffix.length);
  result.set(prefix); result.set(bitmap, prefix.length); result.set(suffix, prefix.length + bitmap.length);
  if (result.length > MAX_PAYLOAD_BYTES) throw new Error('TSPL payload exceeds 4 MB.');
  return result;
}

/** Rasterize text with native Android Canvas/Noto and send as TSPL BITMAP. */
export function sendTsplText(request: Omit<PrintJobRequest, 'profile'> & { profile?: 'tspl-label' }): Promise<Record<string, unknown>> {
  return native().submitPrintJob({ ...request, profile: 'tspl-label' });
}
