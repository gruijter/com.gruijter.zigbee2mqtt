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

import PairSession from 'homey/lib/PairSession';
import Zigbee2MQTTDriver from '../Zigbee2MQTTDriver';

module.exports = class ZigbeeDeviceDriver extends Zigbee2MQTTDriver {

  async onPair(session: PairSession) {
    session.setHandler('list_devices', async () => {
      this.log('Pairing of new Attached device started');
      const bridges = await this.getBridges();
      return bridges.flatMap((bridge) => bridge.devices
        .filter((dev) => dev.definition?.exposes && !dev.disabled)
        .map((dev) => this.pairingEntry(dev.friendly_name, dev.ieee_address, dev, false, {
          uid: dev.ieee_address,
          friendly_name: dev.friendly_name,
          bridge_uid: bridge.getData().id,
          model: dev.definition?.model,
          description: dev.definition?.description,
        })));
    });
  }

};
