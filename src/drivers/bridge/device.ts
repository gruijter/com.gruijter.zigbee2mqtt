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
import type { MqttClient } from 'mqtt';
import {
  DeviceAvailability, Z2MDevice, Z2MGroup, BridgeSettings,
} from '../../types';
import {
  remainingSeconds, restartDevice, setDeviceCapability, setDeviceSetting, setTimeoutPromise, syncCapabilities,
} from '../../utilities';
import Zigbee2MQTTBridgeDriver from './driver';

// Receives the messages of one device or group topic: its state, or its availability
export type DeviceMessageHandler = (kind: 'state' | 'availability', info: any) => void;

const AVAILABILITY = '/availability';
const BRIDGE_TOPICS = ['info', 'logging', 'groups', 'state', 'devices'];

export default class Zigbee2MQTTBridge extends Homey.Device {
  settings: BridgeSettings;
  baseTopic: string;
  devices: (Z2MDevice & DeviceAvailability)[];
  msgCounter: number;
  lastMPMUpdate: number;
  restarting: boolean;
  deleted = false;
  client?: MqttClient;
  joiningTimeout: NodeJS.Timeout | null = null;
  listenersSet = false;
  groups: Z2MGroup[];
  // Identifies this onInit run, so slow work can detect that a restart superseded it
  sessionId: string | null;
  // The Homey devices and groups by their topic. Kept across a restart, so the new MQTT client
  // subscribes them again.
  private deviceHandlers = new Map<string, DeviceMessageHandler>();
  // Availability topics of devices with a '/' in their name: `+/availability` does not match those
  private nestedAvailability = new Set<string>();

  async onInit() {
    try {
      this.sessionId = crypto.randomBytes(4).toString('hex');
      this.settings = this.getSettings() as BridgeSettings;
      this.baseTopic = this.settings.topic;
      this.devices = this.getStoreValue('devices') || [];
      this.groups = this.getStoreValue('groups') || [];
      this.msgCounter = 0;
      this.lastMPMUpdate = Date.now();
      await this.destroyListeners();
      await this.migrate();
      await this.connectBridge();
      this.registerListeners();
      this.restarting = false;
      this.setAvailable().catch(this.error);
      this.log(this.getName(), 'bridge device has been initialized');
    } catch (error) {
      this.error(error);
      this.restarting = false;
      this.restartDevice(60 * 1000).catch((error) => this.error(error));
    }
  }

  async onUninit() {
    this.sessionId = null;
    this.log('Device unInit', this.getName());
    await this.destroyListeners();
    await setTimeoutPromise(5000); // wait 5 secs
  }

  async onAdded() {
    this.log('Device added', this.getName());
  }

  async onSettings({ newSettings }: { newSettings: any }) {
    this.log('Settings changed', { ...newSettings, password: undefined });
    this.restartDevice(1000).catch((error) => this.error(error));
  }

  async onDeleted() {
    this.deleted = true;
    this.sessionId = null;
    await this.destroyListeners();
    this.log('Device deleted', this.getName());
  }

  async migrate() {
    try {
      this.log(`checking device migration for ${this.getName()}`);
      const { sessionId } = this;
      const correctCaps = (this.driver as Zigbee2MQTTBridgeDriver).ds.deviceCapabilities;

      const result = await syncCapabilities(this, correctCaps, {
        // The bridge capability list is fixed, so its order is repaired as well
        enforceOrder: true,
        onFirstChange: () => {
          this.setUnavailable(this.homey.__('status.updating')).catch(this.error);
        },
        isSuperseded: () => this.sessionId !== sessionId,
      });

      if (result === 'aborted') this.log(`migration for ${this.getName()} was superseded by a restart`);
      if (result === 'changed') this.restartDevice(1 * 1000).catch((error) => this.error(error));
    } catch (error) {
      this.error(error);
    }
  }

  async restartDevice(delay?: number) {
    // destroyListeners() ends the MQTT client, so the restart does not leave one behind
    return restartDevice(this, delay);
  }

  async setCapability(capability: string, value: any) {
    return setDeviceCapability(this, capability, value);
  }

  setSetting(setting: string, value: any) {
    return setDeviceSetting(this, setting, value);
  }

  async publish(topic: string, message: string) {
    if (!this.client?.connected) throw Error(this.homey.__('errors.notConnected'));
    await this.client.publishAsync(topic, message);
  }

  // Routes the messages of a device or group topic to its handler
  subscribeDevice(topic: string, handler: DeviceMessageHandler) {
    this.deviceHandlers.set(topic, handler);
    if (this.client?.connected) this.client.subscribeAsync(topic).catch((error) => this.error(error));
  }

  unsubscribeDevice(topic: string, handler: DeviceMessageHandler) {
    if (this.deviceHandlers.get(topic) !== handler) return;
    this.deviceHandlers.delete(topic);
    if (this.client?.connected) this.client.unsubscribeAsync(topic).catch((error) => this.error(error));
  }

  async connectBridge() {
    if (!this.settings.host) throw Error('No MQTT server configured');
    if (this.client) await this.client.endAsync();

    this.log('connecting to MQTT', `${this.settings.host}:${this.settings.port}`);
    const client = await (this.driver as Zigbee2MQTTBridgeDriver).connectMQTT(this.settings);
    this.client = client;
    client
      .on('error', (error) => this.error(error))
      .on('offline', () => this.onDisconnect('mqtt broker is offline'))
      .on('close', () => this.onDisconnect('mqtt closed (disconnected)'))
      .on('end', () => this.onDisconnect('mqtt client ended'))
      .on('reconnect', () => this.log('mqtt is trying to reconnect'))
      .on('connect', () => this.onConnect())
      .on('message', (topic: string, message: Buffer) => {
        this.handleMessage(topic, message).catch((error) => this.error(error));
      });
  }

  private onConnect() {
    this.log('MQTT client connected to broker');
    this.homey.emit('bridgeoffline', false);
    this.setCapability('alarm_offline', false).catch(this.error);
    this.subscribeAll().catch((error) => this.error(error));
    if (this.settings.force_info_log_level) {
      this.setLogLevel('info', 'onInit').catch((error) => this.error(error));
    }
  }

  private onDisconnect(reason: string) {
    this.log(reason);
    this.homey.emit('bridgeoffline', true);
    this.setCapability('alarm_offline', true).catch(this.error);
  }

  // The session is clean, so everything is subscribed again on every connect
  private async subscribeAll() {
    this.nestedAvailability.clear();
    const topics = [
      ...BRIDGE_TOPICS.map((topic) => `${this.baseTopic}/bridge/${topic}`),
      `${this.baseTopic}/+${AVAILABILITY}`,
      ...this.deviceHandlers.keys(),
    ];
    await this.client?.subscribeAsync(topics);
    this.subscribeNestedAvailability();
    this.log('mqtt subscriptions ok');
  }

  private subscribeNestedAvailability() {
    if (!this.client?.connected) return;
    const topics = this.devices
      .filter((dev) => dev.friendly_name?.includes('/'))
      .map((dev) => `${this.baseTopic}/${dev.friendly_name}${AVAILABILITY}`)
      .filter((topic) => !this.nestedAvailability.has(topic));
    if (topics.length === 0) return;
    topics.forEach((topic) => this.nestedAvailability.add(topic));
    this.client.subscribeAsync(topics).catch((error) => this.error(error));
  }

  private async handleMessage(topic: string, message: Buffer) {
    const text = message.toString();
    if (text === '') return;
    const isAvailability = topic.endsWith(AVAILABILITY);
    const bridgePrefix = `${this.baseTopic}/bridge/`;
    const bridgeTopic = topic.startsWith(bridgePrefix) ? topic.slice(bridgePrefix.length) : null;

    let info: any = null;
    try {
      info = JSON.parse(text);
    } catch {
      // plain text, handled below
    }
    if (info === null || typeof info !== 'object') {
      // Availability and bridge state can be plain text: 'online' / 'offline'
      if (!isAvailability && bridgeTopic !== 'state') return;
      info = { state: text };
    }

    if (bridgeTopic !== null) {
      await this.handleBridgeTopic(bridgeTopic, info);
      return;
    }
    const deviceTopic = isAvailability ? topic.slice(0, -AVAILABILITY.length) : topic;
    if (isAvailability) await this.handleAvailability(deviceTopic.slice(this.baseTopic.length + 1), info.state);
    this.deviceHandlers.get(deviceTopic)?.(isAvailability ? 'availability' : 'state', info);
  }

  private async handleBridgeTopic(name: string, info: any) {
    switch (name) {
      case 'info':
        await this.handleInfo(info);
        break;
      case 'state':
        if (info.state === 'online') {
          this.log('Zigbee2MQTT bridge is connected');
          this.homey.emit('bridgeoffline', false);
          await this.setCapability('alarm_offline', false);
        } else if (info.state === 'offline') {
          this.error('Zigbee2MQTT bridge disconnected');
          this.homey.emit('bridgeoffline', true);
          await this.setCapability('alarm_offline', true);
        }
        break;
      case 'logging':
        if (info.level === 'info' && typeof info.message === 'string'
          && info.message.includes('MQTT publish: topic')
          && !info.message.includes(`${this.baseTopic}/bridge/response`)) {
          await this.countMessage();
        }
        break;
      case 'devices':
        if (!Array.isArray(info)) return;
        this.devices = (info as (Z2MDevice & DeviceAvailability)[])
          .filter((device) => ['EndDevice', 'Router', 'GreenPower'].includes(device.type))
          // keep the last known availability
          .map((device) => ({
            ...device,
            availability: this.devices.find((old) => old.ieee_address === device.ieee_address)?.availability,
          } as Z2MDevice & DeviceAvailability));
        this.setStoreValue('devices', this.devices).catch(this.error);
        this.subscribeNestedAvailability();
        this.homey.emit('devicelistupdate', true);
        break;
      case 'groups':
        if (!Array.isArray(info)) return;
        this.groups = info;
        this.setStoreValue('groups', this.groups).catch(this.error);
        this.homey.emit('grouplistupdate', true);
        break;
      default:
    }
  }

  private async handleInfo(info: any) {
    if (info.permit_join !== this.getCapabilityValue('allow_joining')) {
      await this.setCapability('allow_joining', info.permit_join);
      this.log('Allow joining:', info.permit_join);
    }
    this.joiningTimer(info.permit_join_end);

    if (info.config?.devices) await this.setCapability('meter_joined_devices', Object.keys(info.config.devices).length);
    if (info.config?.groups) await this.setCapability('meter_joined_groups', Object.keys(info.config.groups).length);

    const settings = this.getSettings() as BridgeSettings;
    if (info.version !== settings.version) {
      this.setSetting('version', info.version);
      this.notify('notify.updated', { version: info.version });
    }
    const panId = info.network?.pan_id?.toString();
    if (panId !== undefined && panId !== settings.pan_id) {
      this.setSetting('pan_id', panId);
      this.notify('notify.panId', { id: panId });
    }
    const channel = info.network?.channel?.toString();
    if (channel !== undefined && channel !== settings.zigbee_channel) {
      this.setSetting('zigbee_channel', channel);
      this.notify('notify.channel', { channel });
    }
  }

  private notify(key: string, tags: Record<string, string>) {
    const excerpt = this.homey.__(key, tags);
    this.log(excerpt);
    this.homey.notifications.createNotification({ excerpt }).catch((error) => this.error(error));
  }

  private async handleAvailability(deviceName: string, state: DeviceAvailability['availability']) {
    const device = this.devices.find((dev) => dev.friendly_name === deviceName);
    if (device) {
      const previous = device.availability;
      device.availability = state;
      if (previous && previous !== state && (state === 'offline' || state === 'online')) {
        this.homey.flow.getDeviceTriggerCard(`device_${state}`)
          .trigger(this, { device_name: deviceName, ieee_address: device.ieee_address })
          .catch(this.error);
      }
    }
    await this.setCapability('meter_offline_devices', this.devices.filter((dev) => dev.availability === 'offline').length);
  }

  // Messages per minute, from the publishes Zigbee2MQTT logs
  private async countMessage() {
    this.msgCounter += 1;
    const minutesPassed = (Date.now() - this.lastMPMUpdate) / (60 * 1000);
    if (minutesPassed <= 1) return;
    await this.setCapability('meter_mpm', Math.round((10 * this.msgCounter) / minutesPassed) / 10);
    this.lastMPMUpdate = Date.now();
    this.msgCounter = 0;
  }

  // Counts the permit join window down to zero. Called again on every bridge/info message, so it
  // replaces a running countdown instead of leaving a second one running next to it.
  joiningTimer(endTime: number | null) {
    this.stopJoiningTimer();

    const remaining = remainingSeconds(endTime);
    this.setCapability('allow_joining_timeout', remaining).catch(this.error);
    if (remaining <= 0) return;

    this.joiningTimeout = this.homey.setTimeout(() => this.joiningTimer(endTime), 1000);
  }

  stopJoiningTimer() {
    if (this.joiningTimeout) {
      this.homey.clearTimeout(this.joiningTimeout);
      this.joiningTimeout = null;
    }
  }

  async joinOnOff(onoff: boolean, source: string) {
    await this.publish(`${this.baseTopic}/bridge/request/permit_join`, JSON.stringify({ value: onoff, time: onoff ? 240 : 0 }));
    this.log(`Permit_join ${onoff} sent by ${source}`);
  }

  async setLogLevel(level: string, source: string) {
    await this.publish(`${this.baseTopic}/bridge/request/options`, JSON.stringify({ options: { advanced: { log_level: level } } }));
    this.log(`Log level set to ${level} by ${source}`);
  }

  async restart(_ignore: unknown, source: string) {
    await this.publish(`${this.baseTopic}/bridge/request/restart`, '');
    this.log(`Restart Z2M command sent by ${source}`);
  }

  async destroyListeners() {
    this.log('removing listeners', this.getName());
    this.stopJoiningTimer();
    await this.client?.endAsync().catch((error) => this.error(error));
  }

  registerListeners() {
    if (this.listenersSet) return;
    this.log('registering listeners');
    this.registerCapabilityListener('allow_joining', async (onoff: boolean) => {
      await this.joinOnOff(onoff, 'app');
    });
    this.registerCapabilityListener('restart_bridge', async () => {
      await this.restart(null, 'app');
    });
    this.listenersSet = true;
  }

}

module.exports = Zigbee2MQTTBridge;
