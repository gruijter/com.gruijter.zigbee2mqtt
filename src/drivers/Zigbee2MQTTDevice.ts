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
  flowValues, FlowValue, humanize,
} from '../capabilitymap';
import legacyClassAndIcon from '../legacyclass';
import {
  CapabilityMapping, CapabilityMappings, DeviceAvailability, Z2MDevice, Z2MGroup, DeviceSettings, CapabilityOptions, Z2MState,
  zigbeeHerdsmanConverter,
} from '../types';
import {
  restartDevice, setDeviceCapability, setDeviceSetting, setTimeoutPromise, StaleReportFilter, syncCapabilities,
} from '../utilities';
import Zigbee2MQTTBridge, { DeviceMessageHandler } from './bridge/device';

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

// A JSON object, else an empty one
function parseObject(text: string): object {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// The capability options the app sets, to tell whether they changed
const significantOptions = (options: CapabilityOptions) => JSON.stringify([options.units?.en, options.title?.en,
  options.duration, options.min, options.max, options.step, options.values]);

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
  deleted = false;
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
  // Runs migrations one at a time: two overlapping runs would work from a stale capability list
  // and lose the values the first one restores.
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

  // The device whose definition is used: a group uses its first member
  private static definitionOf(deviceInfo: ReturnType<Zigbee2MQTTDevice['getDeviceInfo']>): Z2MDevice | undefined {
    return deviceInfo?.type === 'group' ? deviceInfo.devices[0] : deviceInfo?.device;
  }

  private get definitionDevice(): Z2MDevice | undefined {
    return Zigbee2MQTTDevice.definitionOf(this.getDeviceInfo());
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
      await this.getStatus({ state: '' }, 'appInit')
        .catch((error) => this.log('getStatus during appInit failed:', error.message));

      this.restarting = false;

      if (this.availability === 'offline') {
        await this.setUnavailable(this.homey.__('status.deviceOffline')).catch(this.error);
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
    this.deleted = true;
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
    const device = Zigbee2MQTTDevice.definitionOf(deviceInfo);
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
    const device = this.definitionDevice;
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
        this.setUnavailable(this.homey.__('status.updating')).catch(this.error);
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
      // Most manually mapped switches have their titles in the manifest. The channel of a value
      // is in its title, since the name is the same on every channel: L5, Temperature L2.
      const isSwitch = homeyCapability.includes('onoff');
      if (expose.name && (!isSwitch || isGenericMapping(property, expose)
        || (homeyCapability.includes('.') && !this.manifestTitle(homeyCapability)))) {
        const endpoint = (expose as any).endpoint ? String((expose as any).endpoint).toUpperCase() : '';
        capOptions.title = { en: [isSwitch && endpoint ? '' : humanize(expose.name), endpoint].join(' ').trim() };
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
      const values = this.isAppEnum(homeyCapability)
        && deviceEnumValues(homeyCapability, expose, this.manifestEnumValues(homeyCapability));
      if (values) capOptions.values = values;

      if (Object.keys(capOptions).length > 0
        && significantOptions(this.ownCapabilityOptions(homeyCapability)) !== significantOptions(capOptions)) {
        // Only show migrating message on first change
        if (!optionsChanged) this.setUnavailable(this.homey.__('status.updating')).catch(this.error);
        optionsChanged = true;
        this.log('Migrating capability options for', homeyCapability, JSON.stringify(capOptions));
        await this.setCapabilityOptions(homeyCapability, capOptions).catch(this.error);
        await setTimeoutPromise(2 * 1000);
      }
    }
    if (optionsChanged) this.restartDevice(1000).catch((error) => this.error(error));
  }

  // Homey throws for a capability without options of its own
  private ownCapabilityOptions(capability: string): CapabilityOptions {
    try {
      return this.getCapabilityOptions(capability) as CapabilityOptions;
    } catch {
      return {};
    }
  }

  private manifestTitle(capability: string): unknown {
    return (this.driver.manifest as any).capabilitiesOptions?.[capability]?.title;
  }

  // An enum capability of this app: a text or boolean capability has no picker
  private isAppEnum(capability: string): boolean {
    return (this.homey.manifest as any).capabilities?.[capability.split('.')[0]]?.type === 'enum';
  }

  private manifestEnumValues(capability: string): EnumValue[] {
    return (this.homey.manifest as any).capabilities?.[capability.split('.')[0]]?.values ?? [];
  }

  /**
   * The values of an enum capability as this device shows them: its own, or else the manifest's.
   */
  enumCapabilityValues(capability: string): EnumValue[] {
    return this.ownCapabilityOptions(capability).values ?? this.manifestEnumValues(capability);
  }

  async setCapability(capability: string, value: any) {
    return setDeviceCapability(this, capability, value);
  }

  // ============================================================================
  // Utility Methods
  // ============================================================================

  private deviceSupportsTransition(): boolean {
    return this.definitionDevice?.definition?.options?.some((opt) => opt.name === 'transition') ?? false;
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

  private notSettable(name: string) {
    return Error(this.homey.__('errors.notSettable', { name }));
  }

  // Publishes to the device and remembers which properties a command was sent for
  private async publish(payload: Record<string, unknown> | string, source: string, subtopic = 'set') {
    if (!this.bridge) throw Error(this.homey.__('errors.notConnected'));
    const message = typeof payload === 'string' ? payload : JSON.stringify(payload);
    await this.bridge.publish(`${this.deviceTopic}/${subtopic}`, message);
    if (subtopic === 'set') {
      this.staleReportFilter.commandSent(Object.keys(typeof payload === 'string' ? parseObject(payload) : payload));
    }
    this.log(`${message} sent by ${source}`);
  }

  async getStatus(payload: any, source: string) {
    // skip battery devices
    const deviceInfo = this.getDeviceInfo();
    if (deviceInfo?.type === 'device' && deviceInfo.device.power_source === 'Battery') return;
    await this.publish(payload || { state: '' }, source, 'get');
  }

  async setCommand(payload: Record<string, unknown>, source: string) {
    if (!this.isStoreUpToDate()) throw Error(this.homey.__('errors.notReady'));

    // the first property is the command, a transition can follow it
    const [z2mProperty, value] = Object.entries(payload)[0];
    const expose = this.store.capabilityMappings[z2mProperty]?.expose;
    if (!expose || !(expose.access & 2)) throw this.notSettable(z2mProperty);
    if (expose.type === 'enum' && expose.values && !expose.values.includes(value as string)) {
      throw Error(this.homey.__('errors.notSupported', { value: String(value) }));
    }
    await this.publish(payload, source);
  }

  // The enums of this device for the generic flow cards. Groups use their first member.
  flowEnums(): FlowEnum[] {
    const device = this.definitionDevice;
    if (!device) return [];
    if (this.flowEnumCache?.device !== device) this.flowEnumCache = { device, enums: flowEnums(device) };
    return this.flowEnumCache.enums;
  }

  getEnumValue(property: string): unknown {
    return this.enumValues.get(property);
  }

  async setEnumCommand(property: string, value: string | number, source: string) {
    const flowEnum = this.flowEnums().find((e) => e.property === property);
    if (!flowEnum?.settable) throw this.notSettable(property);
    if (!flowEnum.values.includes(value)) throw Error(this.homey.__('errors.notSupported', { value: String(value) }));
    await this.publish({ [property]: value }, source);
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
    const device = this.definitionDevice;
    if (!device) return [];
    if (this.flowValueCache?.device !== device) this.flowValueCache = { device, values: flowValues(device) };
    return this.flowValueCache.values;
  }

  getFlowValue(property: string): unknown {
    return this.lastValues.get(property);
  }

  async setFlowValue(property: string, value: unknown, source: string) {
    const flowValue = this.flowValues().find((v) => v.property === property);
    if (!flowValue?.settable) throw this.notSettable(property);
    if (flowValue.type === 'numeric') {
      const { min, max, unit } = flowValue;
      if ((min !== undefined && (value as number) < min) || (max !== undefined && (value as number) > max)) {
        throw Error(this.homey.__('errors.outOfRange', { min, max, unit: unit || '' }).trim());
      }
    }
    await this.publish({ [property]: value }, source);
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
    if (!this.isStoreUpToDate()) throw Error(this.homey.__('errors.notReady'));

    // Find the Z2M property for this Homey capability
    const entry = Object.entries(this.store.capabilityMappings).find(
      ([, m]) => m.homeyCapabilities.includes(homeyCapability),
    );

    const converters = entry && getCapabilityConverters(entry[0], entry[1].expose);
    if (!converters?.homeyToZ2m) throw this.notSettable(homeyCapability);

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

  async setCustomPayload(payload: string, source: string) {
    if (!payload) throw Error(this.homey.__('errors.noPayload'));
    await this.publish(payload, source);
  }

  // ============================================================================
  // Bridge Connection and Message Handling Methods
  // ============================================================================

  private readonly onBridgeMessage: DeviceMessageHandler = (kind, info) => {
    this.handleBridgeMessage(kind, info).catch((error) => this.error(error));
  };

  async connectBridge() {
    this.removeBridgeListeners();

    const bridgeDriver = this.homey.drivers.getDriver('bridge');
    await bridgeDriver.ready();
    const bridge = bridgeDriver.getDevices()
      .find((device) => device.getData().id === this.settings.bridge_uid) as Zigbee2MQTTBridge | undefined;
    if (!bridge) throw Error(this.homey.__('errors.bridgeMissing'));
    await bridge.ready();

    this.bridge = bridge;
    this.deviceTopic = `${bridge.settings.topic}/${this.settings.friendly_name}`;
    this.log(`Subscribing to ${this.deviceTopic}`);
    bridge.subscribeDevice(this.deviceTopic, this.onBridgeMessage);
  }

  private removeBridgeListeners() {
    this.bridge?.unsubscribeDevice(this.deviceTopic, this.onBridgeMessage);
  }

  private async handleBridgeMessage(kind: 'state' | 'availability', info: any) {
    if (kind === 'state') {
      if (this.isStoreUpToDate()) await this.handleDeviceStateMessage(info as Z2MState);
      return;
    }
    if (this.zigbee2MqttType === 'Group') return;
    this.availability = info.state;
    if (this.availability === 'online') this.setAvailable().catch(this.error);
    else if (this.availability === 'offline') this.setUnavailable(this.homey.__('status.deviceOffline')).catch(this.error);
  }

  private async handleDeviceStateMessage(z2mState: Z2MState) {
    let requiresMigration = false;
    const discoveredProperties: string[] = this.store.discoveredProperties || [];

    // First pass: check for newly discovered properties missing from Z2M exposes. An exposed
    // property without a mapping was left out on purpose, such as a setting.
    const { definitionDevice } = this;
    for (const z2mProperty of Object.keys(z2mState)) {
      if (!this.store.capabilityMappings?.[z2mProperty] && !discoveredProperties.includes(z2mProperty)
        && isPropertySupported(z2mProperty) && !(definitionDevice && isExposed(definitionDevice, z2mProperty))) {
        this.log(`Discovered supported property '${z2mProperty}' in status report. Adding to capabilities.`);
        discoveredProperties.push(z2mProperty);
        requiresMigration = true;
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
          if (capVal !== '') {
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
      this.setUnavailable(this.homey.__('status.missing')).catch(this.error);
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
        this.setUnavailable(this.homey.__('status.bridgeOffline')).catch(this.error);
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
    this.removeBridgeListeners();
  }

}
