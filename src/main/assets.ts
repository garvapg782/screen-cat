import { app, nativeImage, type NativeImage } from 'electron';
import { join } from 'node:path';

/**
 * `getAppPath()` points at the folder holding package.json in development and
 * at the asar root once packaged, so asset lookups work the same either way.
 */
function assetPath(...segments: string[]): string {
  return join(app.getAppPath(), 'assets', ...segments);
}

export function trayIcon(state: 'watching' | 'paused'): NativeImage {
  const image = nativeImage.createFromPath(assetPath('tray', `${state}.png`));
  // Windows tray wants 16px logical; the source is 32px for HiDPI headroom.
  return image.isEmpty() ? image : image.resize({ width: 16, height: 16 });
}

export function appIcon(): NativeImage {
  return nativeImage.createFromPath(assetPath('cat', 'idle.png'));
}
