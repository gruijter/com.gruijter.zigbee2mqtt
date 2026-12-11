/* eslint-disable no-await-in-loop */
/*
Copyright 2023 - 2026, Robin de Gruijter (gruijter@hotmail.com)

This file is part of com.gruijter.zigbee2mqtt.

com.gruijter.zigbee2mqtt is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

com.gruijter.zigbee2mqtt is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with com.gruijter.zigbee2mqtt.  If not, see <http://www.gnu.org/licenses/>.
*/

'use strict';

import util from 'util';
import { Z2MDevice, Z2MGroup } from './types';

export const setTimeoutPromise = util.promisify(setTimeout);

/**
 * The supported members of a group, sorted on ieee_address. The capability mapping is derived from
 * the first member, so it must not depend on the order in which Zigbee2MQTT lists the devices:
 * re-pairing a member or a rebuilt Z2M database would otherwise silently remap the whole group.
 */
export function groupMembers(group: Z2MGroup, devices: Z2MDevice[]): Z2MDevice[] {
  const members = (group.members || []).map((member) => member.ieee_address);
  return devices
    .filter((dev) => dev.definition?.exposes && members.includes(dev.ieee_address))
    .sort((a, b) => a.ieee_address.localeCompare(b.ieee_address));
}

interface CapabilityHost {
  hasCapability(capability: string): boolean;
  setCapabilityValue(capability: string, value: any): Promise<void>;
  log: (...args: any[]) => void;
}

/**
 * Sets a Homey capability value if the capability exists, swallowing and logging any error.
 */
export async function setDeviceCapability(host: CapabilityHost, capability: string, value: any) {
  if (host.hasCapability(capability) && value !== undefined) {
    await host.setCapabilityValue(capability, value)
      .catch((error) => host.log(error, capability, value));
  }
}

interface CapabilityStateHost {
  getCapabilities(): string[];
  getCapabilityValue(capability: string): any;
}

/**
 * Snapshots the current value of every capability the device has, so values can be restored after
 * a capability migration. Uses the public SDK API on purpose: the undocumented internal
 * `Symbol(state)` does not exist on every SDK/firmware version.
 */
export function getCapabilityValues(host: CapabilityStateHost): Record<string, any> {
  const state: Record<string, any> = {};
  host.getCapabilities().forEach((capability) => {
    state[capability] = host.getCapabilityValue(capability);
  });
  return state;
}

interface MigrationHost extends CapabilityHost, CapabilityStateHost {
  addCapability(capability: string): Promise<void>;
  removeCapability(capability: string): Promise<void>;
  getName(): string;
}

export interface SyncCapabilitiesOptions {
  /** Also repair the order of the capabilities, instead of only adding and removing them */
  enforceOrder?: boolean;
  /** Called once, just before the first capability is changed */
  onFirstChange?: () => void;
  /** Return true when a newer onInit superseded this migration, so it stops halfway */
  isSuperseded?: () => boolean;
  /** Time to let Homey settle after each capability change */
  settleMs?: number;
}

export type SyncCapabilitiesResult = 'unchanged' | 'changed' | 'aborted';

/**
 * Brings the capabilities of a device in line with the given list, restoring the values of the
 * capabilities that survive. Used for the bridge, device and group migrations alike.
 *
 * With enforceOrder the capabilities are rebuilt from the first position that differs, so their
 * order matches the given list as well. Without it only missing capabilities are added and
 * obsolete ones removed, leaving the order of the existing capabilities untouched.
 */
export async function syncCapabilities(
  host: MigrationHost,
  correctCaps: string[],
  options: SyncCapabilitiesOptions = {},
): Promise<SyncCapabilitiesResult> {
  const {
    enforceOrder = false, onFirstChange, isSuperseded, settleMs = 2000,
  } = options;
  const currentCaps = host.getCapabilities();
  let capsToRemove: string[];
  let capsToAdd: string[];

  if (enforceOrder) {
    // Rebuild everything from the first position that differs. Comparing up to the length of both
    // lists also catches trailing capabilities that are gone from correctCaps altogether.
    const maxLen = Math.max(currentCaps.length, correctCaps.length);
    let firstMismatch = -1;
    for (let index = 0; index < maxLen; index += 1) {
      if (currentCaps[index] !== correctCaps[index]) {
        firstMismatch = index;
        break;
      }
    }
    if (firstMismatch === -1) return 'unchanged';
    capsToRemove = currentCaps.slice(firstMismatch);
    capsToAdd = correctCaps.slice(firstMismatch);
  } else {
    capsToRemove = currentCaps.filter((cap) => !correctCaps.includes(cap));
    capsToAdd = correctCaps.filter((cap) => !currentCaps.includes(cap));
  }

  if (capsToRemove.length === 0 && capsToAdd.length === 0) return 'unchanged';

  // Snapshot the values before anything is removed, to restore them on the capabilities that return
  const state = getCapabilityValues(host);
  if (onFirstChange) onFirstChange();

  for (const capability of capsToRemove) {
    if (isSuperseded && isSuperseded()) return 'aborted';
    if (host.hasCapability(capability)) {
      host.log(`removing capability ${capability} for ${host.getName()}`);
      await host.removeCapability(capability).catch((error) => host.log(error));
      await setTimeoutPromise(settleMs); // wait a bit for Homey to settle
    }
  }

  for (const capability of capsToAdd) {
    if (isSuperseded && isSuperseded()) return 'aborted';
    if (!host.hasCapability(capability)) {
      host.log(`adding capability ${capability} for ${host.getName()}`);
      await host.addCapability(capability).catch((error) => host.log(error));
    }
    if (state[capability] !== undefined) {
      host.log(`${host.getName()} restoring value ${capability} to ${state[capability]}`);
      await setDeviceCapability(host, capability, state[capability]);
    }
    await setTimeoutPromise(settleMs); // wait a bit for Homey to settle
  }

  return 'changed';
}

interface RestartableDevice {
  restarting: boolean;
  deleted?: boolean;
  destroyListeners(): void | Promise<void>;
  onInit(): Promise<void>;
  log: (...args: any[]) => void;
  error: (...args: any[]) => void;
}

/**
 * Tears the device down and runs onInit again after a delay. A restart that is already pending
 * wins: onInit clears the flag when it is done. A device deleted in the meantime stays down.
 */
export async function restartDevice(device: RestartableDevice, delay = 5000) {
  if (device.restarting || device.deleted) return;
  device.restarting = true;
  await device.destroyListeners();
  device.log(`Device will restart in ${delay / 1000} seconds`);
  await setTimeoutPromise(delay);
  if (device.deleted) return;
  await device.onInit().catch((error) => device.error(error));
}

/**
 * Seconds left until a timestamp, never negative. Zigbee2MQTT reports the end of the permit join
 * window as an absolute time, and the countdown is derived from it.
 */
export function remainingSeconds(endTime: number | string | null | undefined, now = Date.now()): number {
  if (!endTime) return 0;
  const end = new Date(endTime).getTime();
  if (Number.isNaN(end)) return 0;
  return Math.max(0, Math.round((end - now) / 1000));
}

/**
 * Zigbee2MQTT sends the full cached state with every report. A report that arrives just after a
 * command, before the device confirmed it, still carries the old value and would undo the command
 * in Homey (and fire its flows). Such a value is skipped when it is unchanged since the previous
 * report and a command for it was sent recently. A changed value always passes, without delay.
 */
export class StaleReportFilter {
  private lastReported = new Map<string, string>();
  private lastCommand = new Map<string, number>();

  private window: number;

  constructor(window = 5000) {
    this.window = window;
  }

  commandSent(properties: string[], now = Date.now()) {
    properties.forEach((property) => this.lastCommand.set(property, now));
  }

  isStale(property: string, value: unknown, now = Date.now()): boolean {
    const serialized = JSON.stringify(value);
    const unchanged = this.lastReported.get(property) === serialized;
    this.lastReported.set(property, serialized);
    const commandAt = this.lastCommand.get(property);
    return unchanged && commandAt !== undefined && now - commandAt < this.window;
  }
}

interface SettingsHost {
  settings: any;
  setSettings(settings: Record<string, any>): Promise<void>;
  log: (...args: any[]) => void;
}

/**
 * Updates a single Homey device setting if it changed, swallowing and logging any error.
 */
export function setDeviceSetting(host: SettingsHost, setting: string, value: any) {
  if (host.settings && host.settings[setting] !== value) {
    const settings: Record<string, any> = { [setting]: value };
    host.log('New setting:', settings);
    host.setSettings(settings)
      .catch((error) => host.log(error, setting, value));
  }
}

/**
 * Converts hsb data to rgb object.
 * @param {number} hue Hue [0 - 1]
 * @param {number} sat Saturation [0 - 1]
 * @param {number} dim Brightness [0 - 1]
 * @returns {object} RGB object. [0 - 255]
 */
export const hsbToRgb = (hue: number, sat: number, dim = 1) => {
  let red;
  let green;
  let blue;
  const i = Math.floor(hue * 6);
  const f = hue * 6 - i;
  const p = dim * (1 - sat);
  const q = dim * (1 - f * sat);
  const t = dim * (1 - (1 - f) * sat);
  switch (i % 6) {
    case 0:
      red = dim;
      green = t;
      blue = p;
      break;
    case 1:
      red = q;
      green = dim;
      blue = p;
      break;
    case 2:
      red = p;
      green = dim;
      blue = t;
      break;
    case 3:
      red = p;
      green = q;
      blue = dim;
      break;
    case 4:
      red = t;
      green = p;
      blue = dim;
      break;
    case 5:
      red = dim;
      green = p;
      blue = q;
      break;
    default:
      red = dim;
      green = dim;
      blue = dim;
  }
  const r = Math.round(red * 255);
  const g = Math.round(green * 255);
  const b = Math.round(blue * 255);
  const rgbHexString = `${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  return {
    r,
    g,
    b,
    rgbHexString,
  };
};

/**
 * Converts hue and saturation to CIE xy chromaticity coordinates
 * @param {number} hue Hue [0 - 1]
 * @param {number} sat Saturation [0 - 1]
 * @returns {object} Object with x and y chromaticity coordinates [0-1]
 */
export const hsToXy = (hue: number, sat: number) => {
  // Convert HS to RGB (using full brightness)
  const { r, g, b } = hsbToRgb(hue, sat, 1);

  // Normalize to [0, 1]
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;

  // Apply inverse gamma correction (sRGB to linear)
  const inverseGamma = (c: number) => {
    if (c <= 0.04045) return c / 12.92;
    return ((c + 0.055) / 1.055) ** 2.4;
  };

  const rLinear = inverseGamma(red);
  const gLinear = inverseGamma(green);
  const bLinear = inverseGamma(blue);

  // Convert linear RGB to XYZ (sRGB D65 matrix)
  const X = rLinear * 0.4124 + gLinear * 0.3576 + bLinear * 0.1805;
  const Y = rLinear * 0.2126 + gLinear * 0.7152 + bLinear * 0.0722;
  const Z = rLinear * 0.0193 + gLinear * 0.1192 + bLinear * 0.9505;

  // Convert XYZ to xy chromaticity
  const sum = X + Y + Z;
  if (sum === 0) {
    // Return D65 white point for black
    return { x: 0.3127, y: 0.3290 };
  }

  const x = X / sum;
  const y = Y / sum;

  // Round to 4 decimal places for cleaner values
  return {
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000,
  };
};

/**
 * Converts CIE xyY color coordinates to hue and saturation
 * @param {number} x CIE x chromaticity coordinate [0-1]
 * @param {number} y CIE y chromaticity coordinate [0-1]
 * @param {number} Y Optional: Y luminance [0-1], defaults to 1.0
 * @returns {object} Object with hue [0-360] and saturation [0-100]
 */
export const xyYToHueSat = (x: number, y: number, Y = 1.0) => {
  // Convert xyY to XYZ
  const X = (x * Y) / y;
  const Z = ((1 - x - y) * Y) / y;

  // Convert XYZ to linear RGB (using sRGB D65 white point)
  let r = X * 3.2406 + Y * -1.5372 + Z * -0.4986;
  let g = X * -0.9689 + Y * 1.8758 + Z * 0.0415;
  let b = X * 0.0557 + Y * -0.2040 + Z * 1.0570;

  // Gamut mapping: if any component is negative, shift all towards white
  // This preserves hue and saturation better than simple clamping
  const minRgb = Math.min(r, g, b);
  if (minRgb < 0) {
    r -= minRgb;
    g -= minRgb;
    b -= minRgb;
  }

  // Normalize to [0,1] range (preserves saturation info)
  const maxRgb = Math.max(r, g, b, 0.0001);
  r /= maxRgb;
  g /= maxRgb;
  b /= maxRgb;

  // Apply gamma correction
  const gammaCorrect = (c: number) => {
    if (c <= 0.0031308) return 12.92 * c;
    return 1.055 * (c ** (1 / 2.4)) - 0.055;
  };

  const red = gammaCorrect(r);
  const green = gammaCorrect(g);
  const blue = gammaCorrect(b);

  // Convert RGB to HSV
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;

  let hue = 0;
  if (delta !== 0) {
    if (max === red) {
      // Use proper modulo that handles negative values
      hue = 60 * (((((green - blue) / delta) % 6) + 6) % 6);
    } else if (max === green) {
      hue = 60 * ((blue - red) / delta + 2);
    } else {
      hue = 60 * ((red - green) / delta + 4);
    }
  }

  const saturation = max === 0 ? 0 : (delta / max) * 100;

  // Normalize hue to [0, 360) - ensure 360 becomes 0
  let finalHue = Math.round(hue) % 360;
  if (finalHue < 0) finalHue += 360;

  return {
    hue: finalHue,
    saturation: Math.round(saturation * 100) / 100,
  };
};
