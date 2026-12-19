import { NativeModule, requireOptionalNativeModule } from 'expo-modules-core';

export type HardwareShutterEvent = {
  keyCode: number;
  eventTime: number;
  deviceId: number;
};

type FieldWattShutterEvents = {
  onHardwareShutter: (event: HardwareShutterEvent) => void;
};

declare class FieldWattShutterNativeModule extends NativeModule<FieldWattShutterEvents> {
  setShutterEnabled(enabled: boolean): void;
}

const fieldWattShutterModule =
  requireOptionalNativeModule<FieldWattShutterNativeModule>('FieldWattShutter');

export function isHardwareShutterAvailable(): boolean {
  return fieldWattShutterModule !== null;
}

export function setShutterEnabled(enabled: boolean): void {
  fieldWattShutterModule?.setShutterEnabled(enabled);
}

export function addHardwareShutterListener(
  listener: (event: HardwareShutterEvent) => void
): { remove: () => void } {
  if (!fieldWattShutterModule) {
    return { remove: () => {} };
  }
  return fieldWattShutterModule.addListener('onHardwareShutter', listener);
}
