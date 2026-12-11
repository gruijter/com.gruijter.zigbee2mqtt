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
import PairSession from 'homey/lib/PairSession';
import * as MQTT from 'mqtt';
import type { MqttClient, IClientOptions } from 'mqtt';
import { BridgeSettings, MQTTSettings } from '../../types';
import { setTimeoutPromise } from '../../utilities';

const capabilities = [
  'allow_joining',
  'restart_bridge',
  'allow_joining_timeout',
  'meter_mpm',
  'meter_joined_devices',
  'meter_offline_devices',
  'meter_joined_groups',
  'alarm_offline',
];

export default class Zigbee2MQTTBridgeDriver extends Homey.Driver {
  ds: { deviceCapabilities: string[] };

  async onInit() {
    this.log('zigbee2mqtt bridge driver has been initialized');
    this.ds = { deviceCapabilities: capabilities };
  }

  async onUninit() {
    this.log('driver onUninit');
  }

  async onPair(session: PairSession) {
    let settings: MQTTSettings | null = null;
    let discovered: any = null;

    session.setHandler('mqtt', async (mqttSettings: MQTTSettings) => {
      this.log({ ...mqttSettings, password: undefined });
      settings = { ...mqttSettings, topic: (mqttSettings.topic || '').trim().replace(/\/$/, '') || 'zigbee2mqtt' };
      const client = await this.connectMQTT(settings);
      try {
        discovered = await this.discoverBridge(client, settings.topic);
      } catch (error) {
        this.error(error);
        throw error;
      } finally {
        await client.endAsync().catch((error) => this.error(error));
      }
      await session.showView('list_devices');
      return discovered;
    });

    session.setHandler('list_devices', async () => {
      const { coordinator, network, version } = discovered || {};
      if (!settings || !version || !coordinator || !network) throw Error(this.homey.__('errors.noBridgeInfo', { topic: settings?.topic }));
      const bridgeSettings: BridgeSettings = {
        ...settings,
        version,
        uid: coordinator.ieee_address,
        zigbee_channel: String(network.channel),
        pan_id: String(network.pan_id),
      };
      return [{
        name: `Bridge_${coordinator.ieee_address}`,
        data: { id: coordinator.ieee_address },
        capabilities,
        settings: bridgeSettings,
      }];
    });
  }

  // Returns an MQTT client that connects, and keeps reconnecting, in the background
  async connectMQTT(mqttSettings: MQTTSettings): Promise<MqttClient> {
    const protocol = mqttSettings.tls ? 'mqtts' : 'mqtt';
    const random = Math.random().toString(16).substring(2, 8);
    const bridgeUid = (mqttSettings as BridgeSettings).uid;
    const options: IClientOptions = {
      clientId: bridgeUid ? `Homey_z2m_${bridgeUid}_${random}` : `Homey_z2m_${random}`,
      username: mqttSettings.username || undefined,
      password: mqttSettings.password || undefined,
      // Defaults to false to preserve compatibility with the many local brokers running
      // self-signed certificates. Users who want strict certificate validation can opt in.
      rejectUnauthorized: !!mqttSettings.tls_reject_unauthorized,
      keepalive: 60,
      reconnectPeriod: 10000,
      clean: true,
      queueQoSZero: false,
    };
    return MQTT.connect(`${protocol}://${mqttSettings.host}:${mqttSettings.port}`, options);
  }

  // Waits for the first connection, or fails on the first error or after the timeout
  private waitForConnection(client: MqttClient, timeout = 10000): Promise<void> {
    if (client.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let done: (error?: Error) => void = () => undefined;
      const onConnect = () => done();
      const onError = (error: Error) => done(Error(`${this.homey.__('errors.brokerUnreachable')}: ${error.message}`));
      const timer = this.homey.setTimeout(() => done(Error(this.homey.__('errors.brokerUnreachable'))), timeout);
      done = (error) => {
        this.homey.clearTimeout(timer);
        client.off('connect', onConnect).off('error', onError);
        if (error) reject(error);
        else resolve();
      };
      client.on('connect', onConnect).on('error', onError);
    });
  }

  // Returns the bridge info Zigbee2MQTT publishes retained on the broker
  async discoverBridge(client: MqttClient, baseTopic: string) {
    const infoTopic = `${baseTopic}/bridge/info`;
    await this.waitForConnection(client);
    let listener: ((topic: string, message: Buffer) => void) | undefined;
    try {
      const received = new Promise<any>((resolve) => {
        listener = (topic, message) => {
          if (topic !== infoTopic) return;
          try {
            resolve(JSON.parse(message.toString()));
          } catch {
            // not the bridge info
          }
        };
        client.on('message', listener);
      });
      const granted = await client.subscribeAsync(infoTopic);
      if (granted[0]?.qos === 128) throw Error(this.homey.__('errors.accessDenied', { topic: infoTopic }));
      const info = await Promise.race([received, setTimeoutPromise(5000).then(() => null)]);
      if (!info) throw Error(this.homey.__('errors.noBridgeInfo', { topic: infoTopic }));
      this.log('info received from MQTT bridge', infoTopic);
      return info;
    } finally {
      if (listener) client.off('message', listener);
    }
  }

}

module.exports = Zigbee2MQTTBridgeDriver;
