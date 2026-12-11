/* eslint-disable max-len */
/* eslint-disable camelcase */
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

import Homey from 'homey';
import crypto from 'crypto';
import {
  mapCapabilities, getCapabilityConverters, isPropertySupported, capabilityMappingsSignature, mapClassAndIcon,
  flowEnums, isGenericMapping, FlowEnum, isExposed, deviceEnumValues, EnumValue, standardUnit,
  flowValues, FlowValue,
} from '../capabilitymap';
import legacyClassAndIcon from '../legacyclass';
import {
  CapabilityMapping, CapabilityMappings, DeviceAvailability, Z2MDevice, Z2MGroup, DeviceSettings, CapabilityOptions, Z2MState,
  zigbeeHerdsmanConverter,
} from '../types';
import {
  restartDevice, setDeviceCapability, setDeviceSetting, setTimeoutPromise, StaleReportFilter, syncCapabilities,
} from '../utilities';
import Zigbee2MQTTBridge from './bridge/device';

// Store version - increment when CapabilityMappings format changes.
// Exported so the drivers write it when they store the mappings during pairing: without it the
// store counts as outdated on the first onInit, and incoming state is dropped until it is rewritten.
export const STORE_VERSION = 2;

// Capabilities that support transition duration (when the Z2M device has the transition option).
// Sub-capabilities of a light family are included as well, so dim.11, dim.l1, light_temperature.11
// etc. do not have to be listed one by one. 'onoff' is matched exactly, because its sub-capabilities
// are not always light channels (onoff.backlight, onoff.indicator, ...).
const DURATION_CAPABILITY_FAMILIES = ['dim', 'light_temperature', 'light_hue', 'light_saturation'];
const DURATION_CAPABILITIES = ['onoff'];

// Capabilities whose Homey value is the Z2M value itself, so they can take the range of the device
const RANGE_CAPABILITIES = ['target_temperature', 'measure_temperature', 'measure_humidity'];

function supportsDurationOption(homeyCapability: string): boolean {
  return DURATION_CAPABILITIES.includes(homeyCapability)
    || DURATION_CAPABILITY_FAMILIES.includes(homeyCapability.split('.')[0]);
}

export type DeviceStore = {
  capabilityMappings: CapabilityMappings;
  storeVersion: number;
  discoveredProperties?: string[];
  // Signature of capabilityMappings as stored, so comparing against a freshly mapped definition
  // does not have to re-serialize the stored mapping on every device list update
  mappingsSignature?: string;
  // Set once the class of app version 3.4 was checked against the current class mapping
  classMigrated?: boolean;
};

export default abstract class Zigbee2MQTTDevice extends Homey.Device {
  store: DeviceStore;

  settings: DeviceSettings;
  bridge: Zigbee2MQTTBridge;
  deviceTopic: string;
  restarting: boolean;
  availability: DeviceAvailability['availability'];
  // 'Device' or 'Group', used in the log and in the messages shown on the device
  abstract zigbee2MqttType: string;
  eventListenerBridgeOffline: ((offline: boolean) => void) | null;
  eventListenerListUpdate: (() => void) | null;
  // Homey event that signals the Zigbee2MQTT device or group list was updated
  abstract listUpdateEvent: 'devicelistupdate' | 'grouplistupdate';
  bridgeOffline: boolean;
  // Maps a listener key to the capabilities it was registered for. Homey drops a capability
  // listener together with the capability, so the registered set has to be remembered rather than
  // just the fact that something was registered once.
  capabilityListeners: Record<string, string>;
  unmappedLogged: Set<string> = new Set();
  staleReportFilter = new StaleReportFilter();
  // Last reported value of each flow enum, for the generic enum cards
  private enumValues = new Map<string, unknown>();
  private flowEnumCache: { device: Z2MDevice, enums: FlowEnum[] } | null = null;
  private lastValues = new Map<string, unknown>();
  private flowValueCache: { device: Z2MDevice, values: FlowValue[] } | null = null;
  // Identifies this onInit run, so slow work can detect that a restart superseded it
  sessionId: string | null;
  // Migrations are triggered both by the device list update and by a property discovered in a
  // status report, which can overlap while Zigbee2MQTT restarts. syncCapabilities works from a
  // capability snapshot taken before its per-capability waits, so a second run starting midway
  // would remove and re-add from a stale list and lose the values the first run is restoring.
  private migrationChain: Promise<unknown> = Promise.resolve();

  // Runs fn after any migration that is already in flight for this device has settled
  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.migrationChain.then(fn, fn);
    this.migrationChain = run.catch(() => undefined);
    return run;
  }

  // Returns null (never throws) when the bridge is not ready yet, or when the device/group is
  // not present in the bridge data. Callers must handle null.
  abstract getDeviceInfo(): { type: 'group', device: Z2MGroup, devices: Z2MDevice[] } |
    { type: 'device', device: Z2MDevice } |
    null;

  get isConnected(): boolean {
    return this.bridge?.client?.connected || false;
  }

  // ============================================================================
  // Lifecycle Methods
  // ============================================================================

  async onInit() {
    try {
      this.sessionId = crypto.randomBytes(4).toString('hex');
      this.store = this.getStore() as DeviceStore;
      this.settings = this.getSettings() as DeviceSettings;
      await this.connectBridge();
      await this.migrateStore();
      await this.registerHomeyEventListeners();
      await this.checkChangedOrDeleted();
      await this.migrateClass();
      await this.runExclusive(async () => {
        await this.migrate();
        await this.registerListeners();
      });
      try {
        await this.getStatus({ state: '' }, 'appInit');
      } catch (err: any) {
        this.log('getStatus during appInit failed:', err.message);
      }

      this.restarting = false;

      if (this.availability === 'offline') {
        await this.setUnavailable('Device is offline').catch(this.error);
      } else {
        await this.setAvailable();
      }

      this.log(this.getName(), 'has been initialized');
    } catch (error) {
      this.error(error);
      this.setUnavailable(String(error)).catch(this.error);
      this.restarting = false;
      this.restartDevice(60 * 1000).catch((error) => this.error(error));
    }
  }

  async onUninit() {
    this.sessionId = null;
    this.log(this.zigbee2MqttType, 'unInit', this.getName());
    this.destroyListeners();
    await setTimeoutPromise(2000); // wait 2 secs
  }

  async onAdded() {
    this.log(this.zigbee2MqttType, 'added', this.getName());
    if (this.getClass() !== this.getSettings().homeyclass) {
      this.log(`setting new Class for ${this.getName()}`, this.getSettings().homeyclass);
      await this.setClass(this.getSettings().homeyclass).catch((error) => this.error(error));
    }
    // await this.setCapabilityUnits();
  }

  async onSettings({ newSettings, changedKeys }: { newSettings: any, changedKeys: string[] }) {
    // oldSettings changedKeys
    this.log('Settings changed', newSettings);
    if (changedKeys.includes('homeyclass')) {
      this.log(`setting new Class for ${this.getName()}`, this.getClass(), this.getSettings().homeyclass);
      await this.setClass(newSettings.homeyclass).catch((error) => this.error(error));
    }
    this.restartDevice(1000).catch((error) => this.error(error));
  }

  async onDeleted() {
    this.sessionId = null;
    this.destroyListeners();
    this.log(this.zigbee2MqttType, 'deleted', this.getName());
  }

  // ============================================================================
  // Store and Migration Methods
  // ============================================================================

  isStoreUpToDate(): boolean {
    return !!this.store?.capabilityMappings && this.store.storeVersion === STORE_VERSION;
  }

  async migrateStore() {
    this.log(`checking store migration for ${this.getName()}`);
    let storeChanged = false;

    // Remove unexpected store values
    if (this.store) {
      const keysToKeep = ['capabilityMappings', 'storeVersion', 'discoveredProperties', 'mappingsSignature', 'classMigrated'];
      for (const key of Object.keys(this.store)) {
        if (!keysToKeep.includes(key)) {
          this.log(`Removing deprecated ${key} from store for ${this.getName()}`);
          await this.unsetStoreValue(key);
          storeChanged = true;
        }
      }
    }

    // Deprecated keys removed above are already gone from the store, so this.store has to be
    // refreshed and the change reported even when the mapping itself cannot be checked yet.
    // Returning early without doing so would unset the same keys again on every list update.
    const finish = () => {
      if (storeChanged) this.store = this.getStore() as DeviceStore;
      return storeChanged;
    };

    const deviceInfo = this.getDeviceInfo();

    if (!deviceInfo) {
      this.log(`Cannot migrate store for ${this.getName()}: device info not available yet`);
      return finish();
    }

    const isGroup = deviceInfo.type === 'group';
    const device = isGroup ? deviceInfo.devices[0] : deviceInfo.device;
    if (!device) {
      // Group without supported members, or members not interviewed yet. Keep the existing
      // store and retry on the next device/group list update.
      this.log(`Cannot migrate store for ${this.getName()}: no supported member devices`);
      return finish();
    }

    const discoveredProperties = this.store?.discoveredProperties || [];
    const capabilityMappings = mapCapabilities(device, { isGroup, discoveredProperties });

    // Compare on the fields the app acts on, so a Zigbee2MQTT release that only reworded a
    // description does not migrate every device. The stored signature is kept in the store, so
    // this runs on every device list update without re-serializing the stored mapping as well.
    const mappingsSignature = capabilityMappingsSignature(capabilityMappings);
    const storedSignature = this.store?.mappingsSignature
      ?? (this.store?.capabilityMappings && capabilityMappingsSignature(this.store.capabilityMappings));
    const needsUpdate = !this.store?.capabilityMappings
      || this.store.storeVersion !== STORE_VERSION
      || storedSignature !== mappingsSignature;

    if (needsUpdate) {
      this.log(`Updating capabilityMappings in store for ${this.getName()}`);
      await this.setStoreValue('capabilityMappings', capabilityMappings);
      await this.setStoreValue('mappingsSignature', mappingsSignature);
      await this.setStoreValue('storeVersion', STORE_VERSION);
      this.unmappedLogged.clear();
      storeChanged = true;
    } else if (this.store.mappingsSignature !== mappingsSignature) {
      // Store written by an older version (or during pairing) without the signature: backfill it
      // so the next update takes the cheap path. The mapping itself did not change, so this must
      // not report a change to the caller and trigger a pointless migration.
      await this.setStoreValue('mappingsSignature', mappingsSignature);
      this.store = this.getStore() as DeviceStore;
    }

    return finish();
  }

  // Moves a device that still has the class app version 3.4 gave it to the current class mapping.
  // A class the user chose is kept. Runs once, so the user can pick the old class again later.
  async migrateClass() {
    if (this.store?.classMigrated) return;
    const deviceInfo = this.getDeviceInfo();
    const device = deviceInfo?.type === 'group' ? deviceInfo.devices[0] : deviceInfo?.device;
    if (!device) return;
    const currentClass = this.getSettings().homeyclass;
    const { homeyClass } = mapClassAndIcon(device);
    if (currentClass === legacyClassAndIcon(device).homeyClass && currentClass !== homeyClass) {
      this.log(`migrating class of ${this.getName()} from ${currentClass} to ${homeyClass}`);
      await this.setSettings({ homeyclass: homeyClass });
      this.settings = this.getSettings() as DeviceSettings;
      await this.setClass(homeyClass);
    }
    await this.setStoreValue('classMigrated', true);
    this.store = this.getStore() as DeviceStore;
  }

  async migrate() {
    this.log(`checking device migration for ${this.getName()}`);

    if (!this.isStoreUpToDate()) {
      this.log(`Store outdated for ${this.getName()}, waiting for device to be available`);
      return false;
    }
    const { capabilityMappings } = this.store;
    const mappedCaps = [...new Set(Object.values(capabilityMappings).flatMap((m) => m.homeyCapabilities))];
    const { sessionId } = this;

    const result = await syncCapabilities(this, mappedCaps, {
      // The capability order follows from the Z2M exposes, reordering existing devices would mean
      // removing and re-adding capabilities that are perfectly fine
      enforceOrder: false,
      onFirstChange: () => {
        this.setUnavailable(`${this.zigbee2MqttType} is migrating. Please wait!`).catch(this.error);
        this.log(`${this.getName()} is migrating. Please wait!`);
      },
      isSuperseded: () => this.sessionId !== sessionId,
    });

    if (result === 'aborted') {
      this.log(`migration for ${this.getName()} was superseded by a restart`);
      return false;
    }
    if (result === 'unchanged') this.log(`No migration needed for ${this.getName()}`);

    await this.setCapabilityUnits();

    if (result === 'changed' && this.availability !== 'offline' && !this.bridgeOffline && !this.restarting) {
      this.setAvailable().catch(this.error);
    }

    return result === 'changed';
  }

  async setCapabilityUnits() {
    this.log(`Checking Capability Units and Titles for ${this.getName()}`);
    let optionsChanged = false;
    const { capabilityMappings } = this.store;
    if (!capabilityMappings) return;

    const supportsTransition = this.deviceSupportsTransition();

    // Flatten mappings to iterate over all capabilities
    const allMappings = Object.entries(capabilityMappings).flatMap(
      ([property, { homeyCapabilities, expose }]) => homeyCapabilities.map((cap) => ({ cap, expose, property })),
    );

    for (const { cap: homeyCapability, expose, property } of allMappings) {
      const capOptions: CapabilityOptions = {};

      if (expose.type === 'numeric' && expose.unit) {
        capOptions.units = { en: standardUnit(homeyCapability, expose.unit)?.unit ?? expose.unit };
      }
      // Manually mapped switches have their titles in the manifest
      if (expose.name && (!homeyCapability.includes('onoff') || isGenericMapping(property, expose))) {
        const title = expose.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
        capOptions.title = { en: title };
      }
      // Add duration support for eligible capabilities on devices that support transition
      if (supportsTransition && supportsDurationOption(homeyCapability)) {
        capOptions.duration = true;
      }
      if (expose.type === 'numeric' && (expose.access & 2) && RANGE_CAPABILITIES.includes(homeyCapability.split('.')[0])
        && expose.value_min !== undefined && expose.value_max !== undefined) {
        capOptions.min = expose.value_min;
        capOptions.max = expose.value_max;
        if (expose.value_step) capOptions.step = expose.value_step;
      }
      const values = deviceEnumValues(homeyCapability, expose, this.manifestEnumValues(homeyCapability));
      if (values) capOptions.values = values;

      if (Object.keys(capOptions).length > 0) {
        // check if the options changed for this capability
        let currentCapOptions: any = {};
        try {
          currentCapOptions = this.getCapabilityOptions(homeyCapability);
        } catch {
          this.log(`${this.getName()} has no capability options set for ${homeyCapability}`);
        }
        if (currentCapOptions.units?.en !== capOptions.units?.en
          || currentCapOptions.title?.en !== capOptions.title?.en
          || currentCapOptions.duration !== capOptions.duration
          || currentCapOptions.min !== capOptions.min
          || currentCapOptions.max !== capOptions.max
          || currentCapOptions.step !== capOptions.step
          || JSON.stringify(currentCapOptions.values) !== JSON.stringify(capOptions.values)) {
          if (!optionsChanged) {
            // Only show migrating message on first change
            this.setUnavailable(`${this.zigbee2MqttType} is migrating. Please wait!`).catch(this.error);
          }
          optionsChanged = true;
          this.log('Migrating capability options for', homeyCapability, JSON.stringify(capOptions));
          await this.setCapabilityOptions(homeyCapability, capOptions).catch(this.error);
          await setTimeoutPromise(2 * 1000).catch((error) => this.log(error));
        }
      }
    }
    if (optionsChanged) this.restartDevice(1000).catch((error) => this.error(error));
  }

  private manifestEnumValues(capability: string): EnumValue[] {
    return (this.homey.manifest as any).capabilities?.[capability.split('.')[0]]?.values ?? [];
  }

  /**
   * The values of an enum capability as this device shows them: its own, or else the manifest's.
   */
  enumCapabilityValues(capability: string): EnumValue[] {
    try {
      const { values } = this.getCapabilityOptions(capability) as { values?: EnumValue[] };
      if (values) return values;
    } catch {
      // no options of its own
    }
    return this.manifestEnumValues(capability);
  }

  async setCapability(capability: string, value: any) {
    return setDeviceCapability(this, capability, value);
  }

  // ============================================================================
  // Utility Methods
  // ============================================================================

  private deviceSupportsTransition(): boolean {
    const deviceInfo = this.getDeviceInfo();
    if (!deviceInfo) return false;
    const device = deviceInfo.type === 'group' ? deviceInfo.devices[0] : deviceInfo.device;
    return device?.definition?.options?.some((opt) => opt.name === 'transition') ?? false;
  }

  private static durationToTransition(durationMs: unknown): number | undefined {
    if (typeof durationMs !== 'number' || durationMs <= 0) return undefined;
    return Math.round(durationMs / 100) / 10; // round to 0.1s precision
  }

  async restartDevice(delay?: number) {
    return restartDevice(this, delay);
  }

  setSetting(setting: string, value: any) {
    return setDeviceSetting(this, setting, value);
  }

  // ============================================================================
  // Command Methods
  // ============================================================================

  async getStatus(payload: any, source: string) {
    if (!this.isConnected) throw new Error('Bridge is not connected');

    const deviceInfo = this.getDeviceInfo();

    // skip battery devices
    if (deviceInfo?.type === 'device' && deviceInfo.device.power_source === 'Battery') return;

    const pl = payload || { state: '' };
    await this.bridge.client.publishAsync(`${this.deviceTopic}/get`, JSON.stringify(pl));
    this.log(`${JSON.stringify(pl)} sent by ${source}`);
  }

  async setCommand(payload: any, source: string) {
    if (!this.isConnected) throw Error('Bridge is not connected');
    if (!this.isStoreUpToDate()) throw Error('Store outdated');
    if (!payload) throw Error('setCommand started without payload');

    // get the capability mapping for this command
    const [payLoadArray] = Object.entries(payload);
    const z2mProperty = payLoadArray[0] as string;
    const mapping = this.store.capabilityMappings[z2mProperty];
    if (!mapping) throw Error(`${z2mProperty} capability not supported`);

    const { expose } = mapping;

    // check if command is settable
    const mask = 0b00010;
    const settable = (expose.access & mask) === mask;
    if (!settable) throw Error(`${z2mProperty} capability is not settable`);

    // check if ENUM command is supported by this device
    if (expose.type === 'enum' && expose.values && !expose.values.includes(payLoadArray[1] as string)) {
      throw Error(`${payLoadArray[1]} command not supported`);
    }

    await this.bridge.client.publishAsync(`${this.deviceTopic}/set`, JSON.stringify(payload));
    this.staleReportFilter.commandSent(Object.keys(payload));
    this.log(`${JSON.stringify(payload)} sent by ${source}`);
  }

  // The enums of this device for the generic flow cards. Groups use their first member.
  flowEnums(): FlowEnum[] {
    const deviceInfo = this.getDeviceInfo();
    const device = deviceInfo?.type === 'group' ? deviceInfo.devices[0] : deviceInfo?.device;
    if (!device) return [];
    if (this.flowEnumCache?.device !== device) this.flowEnumCache = { device, enums: flowEnums(device) };
    return this.flowEnumCache.enums;
  }

  getEnumValue(property: string): unknown {
    return this.enumValues.get(property);
  }

  async setEnumCommand(property: string, value: string | number, source: string) {
    if (!this.isConnected) throw Error('Bridge is not connected');
    const flowEnum = this.flowEnums().find((e) => e.property === property);
    if (!flowEnum?.settable) throw Error(`${property} is not settable`);
    if (!flowEnum.values.includes(value)) throw Error(`${value} command not supported`);
    const payload = { [property]: value };
    await this.bridge.client.publishAsync(`${this.deviceTopic}/set`, JSON.stringify(payload));
    this.staleReportFilter.commandSent([property]);
    this.log(`${JSON.stringify(payload)} sent by ${source}`);
  }

  // Fires the generic enum trigger on a change. The first report after a start only sets the baseline.
  private trackEnumValue(property: string, value: unknown) {
    if (!this.flowEnums().some((e) => e.property === property && e.readable)) return;
    const previous = this.enumValues.get(property);
    this.enumValues.set(property, value);
    if (previous === undefined || previous === value) return;
    this.homey.flow.getDeviceTriggerCard('enum_changed')
      .trigger(this, { value: String(value) }, { property, value })
      .catch(this.error);
  }

  // The numbers, on/offs and texts of this device for the generic flow cards. Groups use their first member.
  flowValues(): FlowValue[] {
    const deviceInfo = this.getDeviceInfo();
    const device = deviceInfo?.type === 'group' ? deviceInfo.devices[0] : deviceInfo?.device;
    if (!device) return [];
    if (this.flowValueCache?.device !== device) this.flowValueCache = { device, values: flowValues(device) };
    return this.flowValueCache.values;
  }

  getFlowValue(property: string): unknown {
    return this.lastValues.get(property);
  }

  async setFlowValue(property: string, value: unknown, source: string) {
    if (!this.isConnected) throw Error('Bridge is not connected');
    const flowValue = this.flowValues().find((v) => v.property === property);
    if (!flowValue?.settable) throw Error(`${property} is not settable`);
    if (flowValue.type === 'numeric') {
      const { min, max, unit } = flowValue;
      if ((min !== undefined && (value as number) < min) || (max !== undefined && (value as number) > max)) {
        throw Error(this.homey.__('errors.outOfRange', { min, max, unit: unit || '' }).trim());
      }
    }
    const payload = { [property]: value };
    await this.bridge.client.publishAsync(`${this.deviceTopic}/set`, JSON.stringify(payload));
    this.staleReportFilter.commandSent([property]);
    this.log(`${JSON.stringify(payload)} sent by ${source}`);
  }

  // Fires the generic value triggers on a change. The first report after a start only sets the baseline.
  private trackFlowValue(property: string, value: unknown) {
    const previous = this.lastValues.get(property);
    this.lastValues.set(property, value);
    if (previous === undefined || previous === value || value === null || value === undefined) return;
    const flowValue = this.flowValues().find((v) => v.property === property && v.readable);
    if (!flowValue) return;
    let trigger: Promise<unknown>;
    if (flowValue.type === 'numeric') {
      trigger = this.homey.flow.getDeviceTriggerCard('value_changed').trigger(this, { value: Number(value) }, { property });
    } else if (flowValue.type === 'binary') {
      const state = value === flowValue.valueOn ? 'on' : 'off';
      trigger = this.homey.flow.getDeviceTriggerCard('status_changed').trigger(this, {}, { property, state });
    } else {
      trigger = this.homey.flow.getDeviceTriggerCard('text_changed').trigger(this, { value: String(value) }, { property });
    }
    trigger.catch(this.error);
  }

  // Set command by Homey capability name (used by flow action cards)
  async setCapabilityCommand(homeyCapability: string, value: any, source: string) {
    if (!this.isStoreUpToDate()) throw Error('Store outdated');

    // Find the Z2M property for this Homey capability
    const entry = Object.entries(this.store.capabilityMappings).find(
      ([, m]) => m.homeyCapabilities.includes(homeyCapability),
    );

    if (!entry) throw Error(`${homeyCapability} capability not mapped`);
    const [foundZ2mProperty, { expose: foundExpose }] = entry;

    const converters = getCapabilityConverters(foundZ2mProperty, foundExpose);
    if (!converters?.homeyToZ2m) throw Error(`${homeyCapability} is not settable`);

    const command = converters.homeyToZ2m(
      { [homeyCapability]: value },
      (cap) => this.getCapabilityValue(cap),
    );
    if (command) {
      await this.setCommand(command, source);
    }
  }

  // Throws when the value is outside the range the device declares for this capability
  checkRange(homeyCapability: string, value: number) {
    const mapping = Object.values(this.store.capabilityMappings || {})
      .find((m) => m.homeyCapabilities.includes(homeyCapability));
    if (mapping?.expose.type !== 'numeric') return;
    const { value_min: min, value_max: max, unit } = mapping.expose as zigbeeHerdsmanConverter.Numeric;
    if (min === undefined || max === undefined) return;
    if (value < min || value > max) {
      throw Error(this.homey.__('errors.outOfRange', { min, max, unit: unit || '' }).trim());
    }
  }

  async setCustomPayload(payload: any, source: string) {
    if (!this.isConnected) throw Error('Bridge is not connected');
    if (!this.isStoreUpToDate()) throw Error('Store outdated');
    if (!payload) throw Error('setCommand started without payload');

    await this.bridge.client.publishAsync(`${this.deviceTopic}/set`, payload);
    try {
      const parsed = JSON.parse(payload);
      if (parsed && typeof parsed === 'object') this.staleReportFilter.commandSent(Object.keys(parsed));
    } catch {
      // not JSON: nothing to track
    }
    this.log(`${payload} sent by ${source}`);
  }

  // ============================================================================
  // Bridge Connection and Message Handling Methods
  // ============================================================================

  private handleBridgeMessage: ((topic: string, message: any) => void) | null = null;
  private subscribeBridgeTopics: (() => void) | null = null;

  async connectBridge() {
    if (this.bridge) this.removeBridgeListeners();

    const bridgeDriver = this.homey.drivers.getDriver('bridge');
    await bridgeDriver.ready();
    if (bridgeDriver.getDevices().length < 1) throw Error('The source bridge device is missing in Homey.');

    const bridge = bridgeDriver.getDevice({ id: this.settings.bridge_uid }) as Zigbee2MQTTBridge;
    if (!bridge) throw Error('The source bridge device is missing in Homey.');
    await bridge.ready();
    if (!bridge.client) throw Error('Cannot connect to source bridge device in Homey.');

    this.bridge = bridge;
    this.deviceTopic = `${bridge.settings.topic}/${this.settings.friendly_name}`;

    this.handleBridgeMessage = (topic: string, message: any) => {
      (async () => {
        try {
          if (message.toString() !== '' && topic.startsWith(this.deviceTopic)) {
            let info: any = {};
            try {
              info = JSON.parse(message);
            } catch {
              // fallback for plain text availability payloads
              if (topic === `${this.deviceTopic}/availability`) {
                info = { state: message.toString() };
              }
            }

            if (topic === this.deviceTopic) {
              const state = info as Z2MState;
              if (this.isStoreUpToDate()) {
                await this.handleDeviceStateMessage(state);
              }
            }

            if (this.zigbee2MqttType !== 'Group' && topic === `${this.deviceTopic}/availability`) {
              this.availability = info && info.state;
              if (this.availability === 'online') this.setAvailable().catch(this.error);
              else if (this.availability === 'offline') this.setUnavailable('Device is offline').catch(this.error);
            }
          }
        } catch (error) {
          this.error(error);
        }
      })().catch((error) => this.error(error));
    };

    this.subscribeBridgeTopics = () => {
      (async () => {
        try {
          this.log(`Subscribing to ${this.deviceTopic}`);
          await this.bridge.client.subscribeAsync([`${this.deviceTopic}`]); // device state updates
          await this.bridge.client.subscribeAsync([`${this.deviceTopic}/availability`]); // device availability updates
          this.log(`${this.getName()} mqtt subscriptions ok`);
        } catch (error) {
          this.error(error);
        }
      })().catch((error) => this.error(error));
    };

    this.log('connecting to Bridge MQTT');
    this.bridge.client
      .on('connect', this.subscribeBridgeTopics)
      .on('message', this.handleBridgeMessage);

    if (this.bridge.client.connected) {
      await this.subscribeBridgeTopics();
    }
  }

  private removeBridgeListeners() {
    if (!this.bridge?.client) return;
    if (this.subscribeBridgeTopics) this.bridge.client.removeListener('connect', this.subscribeBridgeTopics);
    if (this.handleBridgeMessage) this.bridge.client.removeListener('message', this.handleBridgeMessage);
  }

  private async handleDeviceStateMessage(z2mState: Z2MState) {
    let requiresMigration = false;
    const discoveredProperties: string[] = this.store.discoveredProperties || [];

    // First pass: check for newly discovered properties missing from Z2M exposes. An exposed
    // property without a mapping was left out on purpose, such as a setting.
    const deviceInfo = this.getDeviceInfo();
    const definitionDevice = deviceInfo?.type === 'group' ? deviceInfo.devices[0] : deviceInfo?.device;
    for (const [z2mProperty] of Object.entries(z2mState)) {
      const mapping = this.store.capabilityMappings?.[z2mProperty];
      if (!mapping) {
        if (!discoveredProperties.includes(z2mProperty) && isPropertySupported(z2mProperty)
          && !(definitionDevice && isExposed(definitionDevice, z2mProperty))) {
          this.log(`Discovered supported property '${z2mProperty}' in status report. Adding to capabilities.`);
          discoveredProperties.push(z2mProperty);
          requiresMigration = true;
        }
      }
    }

    if (requiresMigration) {
      await this.setStoreValue('discoveredProperties', discoveredProperties);
      this.store.discoveredProperties = discoveredProperties;
      await this.runExclusive(async () => {
        await this.migrateStore();
        await this.migrate();
        await this.registerListeners();
      });
    }

    // Second pass: process the capability values
    for (const [z2mProperty, z2mValue] of Object.entries(z2mState)) {
      if (this.staleReportFilter.isStale(z2mProperty, z2mValue)) {
        this.log(`Skipping stale ${z2mProperty} report`);
        continue;
      }
      this.trackEnumValue(z2mProperty, z2mValue);
      this.trackFlowValue(z2mProperty, z2mValue);
      const mapping = this.store.capabilityMappings?.[z2mProperty];
      if (!mapping) {
        if (!this.unmappedLogged.has(z2mProperty) && !isPropertySupported(z2mProperty)) {
          this.log(`Capability ${z2mProperty} not mapped`);
          this.unmappedLogged.add(z2mProperty);
        }
        continue;
      }

      const converters = getCapabilityConverters(z2mProperty, mapping.expose);
      if (!converters) continue;

      const capValues = converters.z2mToHomey(z2mValue, z2mState, this);

      // Skip if converter returns null (indicates capability should not be set)
      if (!capValues) continue;

      for (const [capName, capVal] of Object.entries(capValues)) {
        // Skip undefined or null values
        if (capVal === undefined || capVal === null) continue;

        // Add extra triggers for ACTION
        if (capName === 'action') {
          if (capVal !== null && capVal !== '') {
            const tokens = { action: capVal };
            const state = { event: capVal };
            this.homey.flow
              .getDeviceTriggerCard('action_event_received')
              .trigger(this, tokens, state)
              .catch(this.error);
          }
          // Homey only fires the 'action changed' card on an actual value change, so a repeat of the
          // same action needs a reset in between. Reset only then, to keep '---' out of the flow
          // token for every other action.
          if (this.hasCapability(capName) && this.getCapabilityValue(capName) === capVal) {
            await this.setCapability(capName, '---').catch(this.error);
          }
        }

        await this.setCapability(capName, capVal).catch(this.error);
      }
    }
  }

  // ============================================================================
  // Device Management Methods
  // ============================================================================

  async checkChangedOrDeleted() {
    const deviceInfo = this.getDeviceInfo();

    if (!deviceInfo) {
      const isGroup = this.zigbee2MqttType === 'Group';
      const list = isGroup ? this.bridge?.groups : this.bridge?.devices;

      if (!list || list.length === 0) {
        this.log(`Bridge ${isGroup ? 'group' : 'device'} list is empty, waiting for update before assuming deleted...`);
        return;
      }

      // Device or group was deleted in Zigbee2MQTT
      this.error(this.zigbee2MqttType, 'was deleted in Zigbee2MQTT', this.settings.friendly_name);
      this.setUnavailable(`${this.zigbee2MqttType} went missing in Zigbee2MQTT`).catch(this.error);
      this.availability = 'offline';
    } else {
      // A Zigbee2MQTT upgrade can change what a device exposes while the app stays on the same
      // version, and this runs on every device list update, so let migrateStore compare the live
      // definition against the stored mapping. It also covers a store that is simply outdated.
      await this.runExclusive(async () => {
        if (await this.migrateStore()) {
          this.log(`Mapping changed for ${this.getName()}, migrating...`);
          await this.migrate();
          await this.registerListeners();
        }
      });

      if (deviceInfo.device.friendly_name !== this.settings.friendly_name) {
        // Device renamed
        this.log(this.zigbee2MqttType, 'was renamed in Zigbee2MQTT', this.settings.friendly_name, deviceInfo.device.friendly_name);
        this.setSetting('friendly_name', deviceInfo.device.friendly_name);
        this.restartDevice(1000).catch((error) => this.error(error));
      }
    }
  }

  // ============================================================================
  // Listener Registration Methods
  // ============================================================================

  async registerHomeyEventListeners() {
    this.removeListUpdateListener();
    this.eventListenerListUpdate = () => {
      this.checkChangedOrDeleted().catch((error) => this.error(error));
    };
    this.homey.on(this.listUpdateEvent, this.eventListenerListUpdate);

    if (this.eventListenerBridgeOffline) {
      this.homey.removeListener('bridgeoffline', this.eventListenerBridgeOffline);
    }
    this.eventListenerBridgeOffline = (offline: boolean) => {
      if (offline) {
        this.setUnavailable('Bridge is offline').catch(this.error);
        this.bridgeOffline = true;
      } else if (this.bridgeOffline) {
        this.bridgeOffline = false;
        if (this.availability !== 'offline') {
          this.setAvailable().catch(this.error);
        }
      }
    };
    this.homey.on('bridgeoffline', this.eventListenerBridgeOffline);
  }

  async registerListeners() {
    if (!this.capabilityListeners) this.capabilityListeners = {};
    if (!this.isStoreUpToDate()) return;

    for (const [z2mProperty, mapping] of Object.entries(this.store.capabilityMappings)) {
      if (mapping.homeyCapabilities.length > 1) {
        this.registerMultiCapListener(z2mProperty, mapping);
      } else {
        this.registerSingleCapListener(z2mProperty, mapping);
      }
    }
  }

  private registerMultiCapListener(z2mProperty: string, mapping: CapabilityMapping) {
    const listenerKey = `multi_${z2mProperty}`;

    const converters = getCapabilityConverters(z2mProperty, mapping.expose);
    if (!converters?.homeyToZ2m) return;

    const deviceCaps = mapping.homeyCapabilities.filter((cap) => this.getCapabilities().includes(cap));
    if (deviceCaps.length === 0) {
      // Every capability of this mapping is gone, and Homey removed the listener with them
      delete this.capabilityListeners[listenerKey];
      return;
    }
    // Re-register when the set of capabilities changed: a capability that Zigbee2MQTT dropped and
    // later exposes again is added back without a listener, so its control would do nothing
    if (this.capabilityListeners[listenerKey] === deviceCaps.join(',')) return;

    this.log(`${this.getName()} adding multi-capability listener for ${z2mProperty}: ${deviceCaps.join(', ')}`);
    this.registerMultipleCapabilityListener(
      deviceCaps,
      async (changedValues: Record<string, any>, capabilityOptions: Record<string, any>) => {
        const command = converters.homeyToZ2m?.(changedValues, (cap) => this.getCapabilityValue(cap));
        if (command) {
          const durationMs = Object.values(capabilityOptions).find((opt) => typeof opt?.duration === 'number')?.duration;
          const transition = Zigbee2MQTTDevice.durationToTransition(durationMs);
          if (transition !== undefined) command.transition = transition;
          await this.setCommand(command, 'app');
        }
      },
      500,
    );
    this.capabilityListeners[listenerKey] = deviceCaps.join(',');
  }

  private registerSingleCapListener(z2mProperty: string, mapping: CapabilityMapping) {
    const converters = getCapabilityConverters(z2mProperty, mapping.expose);
    if (!converters?.homeyToZ2m) return;

    const [homeyCapability] = mapping.homeyCapabilities;
    if (!this.getCapabilities().includes(homeyCapability)) {
      // Homey drops the listener with the capability, so forget it here: otherwise a capability
      // that Zigbee2MQTT exposes again later is skipped below and its control does nothing
      delete this.capabilityListeners[homeyCapability];
      return;
    }
    if (this.capabilityListeners[homeyCapability]) return;

    this.log(`${this.getName()} adding capability listener ${homeyCapability}`);
    this.registerCapabilityListener(homeyCapability, async (val: any, opts: any) => {
      const command = converters.homeyToZ2m?.({ [homeyCapability]: val }, (cap) => this.getCapabilityValue(cap));
      if (command) {
        const transition = Zigbee2MQTTDevice.durationToTransition(opts?.duration);
        if (transition !== undefined) command.transition = transition;
        await this.setCommand(command, 'app');
      }
    });
    this.capabilityListeners[homeyCapability] = homeyCapability;
  }

  private removeListUpdateListener() {
    if (this.eventListenerListUpdate) {
      this.homey.removeListener(this.listUpdateEvent, this.eventListenerListUpdate);
      this.eventListenerListUpdate = null;
    }
  }

  destroyListeners() {
    this.log('removing listeners', this.getName());
    this.removeListUpdateListener();
    if (this.eventListenerBridgeOffline) {
      this.homey.removeListener('bridgeoffline', this.eventListenerBridgeOffline);
      this.eventListenerBridgeOffline = null;
    }
    this.removeBridgeListeners(); // returns early when there is no bridge client
  }

}
