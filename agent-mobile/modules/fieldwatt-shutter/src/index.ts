import { NativeModule, requireOptionalNativeModule } from 'expo-modules-core';

export type HardwareShutterEvent = {
  keyCode: number;
  eventTime: number;
  deviceId: number;
  downTime: number;
  sessionId: string;
};

type FieldWattShutterEvents = {
  onHardwareShutter: (event: HardwareShutterEvent) => void;
};

declare class FieldWattShutterNativeModule extends NativeModule<FieldWattShutterEvents> {
  activateShutter(sessionId: string): boolean;
  deactivateShutter(sessionId: string): void;
}

const fieldWattShutterModule =
  requireOptionalNativeModule<FieldWattShutterNativeModule>('FieldWattShutter');

export function isHardwareShutterAvailable(): boolean {
  return fieldWattShutterModule !== null;
}

export function activateShutter(sessionId: string): boolean {
  if (!fieldWattShutterModule) return false;
  return Boolean(fieldWattShutterModule.activateShutter(sessionId));
}

export function deactivateShutter(sessionId: string): void {
  fieldWattShutterModule?.deactivateShutter(sessionId);
}

export function addHardwareShutterListener(
  listener: (event: HardwareShutterEvent) => void
): { remove: () => void } {
  if (!fieldWattShutterModule) {
    return { remove: () => {} };
  }
  return fieldWattShutterModule.addListener('onHardwareShutter', listener);
}
