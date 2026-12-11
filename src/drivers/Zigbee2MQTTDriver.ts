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
import Zigbee2MQTTBridge from './bridge/device';
import { mapCapabilities, mapClassAndIcon } from '../capabilitymap';
import { DeviceSettings, Z2MDevice } from '../types';
import { STORE_VERSION } from './Zigbee2MQTTDevice';

export default class Zigbee2MQTTDriver extends Homey.Driver {

  async onInit() {
    this.log('Device driver has been initialized');
  }

  async onUninit() {
    this.log('driver onUninit');
  }

  // The bridges in Homey, for pairing
  protected async getBridges(): Promise<Zigbee2MQTTBridge[]> {
    const bridgeDriver = this.homey.drivers.getDriver('bridge');
    await bridgeDriver.ready();
    const bridges = bridgeDriver.getDevices() as unknown as Zigbee2MQTTBridge[];
    if (bridges.length === 0) throw Error(this.homey.__('errors.noBridge'));
    return bridges;
  }

  // A device or group to pair, with the capabilities, class and icon of the device it maps
  protected pairingEntry(
    name: string,
    id: string | number,
    device: Z2MDevice,
    isGroup: boolean,
    settings: Omit<DeviceSettings, 'homeyclass'> & Record<string, unknown>,
  ) {
    const capabilityMappings = mapCapabilities(device, { isGroup });
    const { homeyClass, icon } = mapClassAndIcon(device);
    return {
      name,
      data: { id },
      icon, // relative to /drivers/<driver_id>/assets/
      capabilities: Object.values(capabilityMappings).flatMap((m) => m.homeyCapabilities),
      store: { capabilityMappings, storeVersion: STORE_VERSION },
      settings: { ...settings, homeyclass: homeyClass },
    };
  }

}
