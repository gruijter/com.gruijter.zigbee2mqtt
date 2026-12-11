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
import { groupMembers } from '../../utilities';

const unique = (texts: (string | undefined)[]) => [...new Set(texts.filter((text) => text))].join(', ');

module.exports = class ZigbeeGroupDriver extends Zigbee2MQTTDriver {

  async onPair(session: PairSession) {
    session.setHandler('list_devices', async () => {
      this.log('Pairing of new Attached group started');
      const bridges = await this.getBridges();
      return bridges.flatMap((bridge) => bridge.groups.flatMap((group) => {
        const devices = groupMembers(group, bridge.devices);
        // A group with members that Zigbee2MQTT does not (yet) support, or that are still
        // interviewing, is skipped instead of failing the pairing of all other groups
        if (devices.length === 0) {
          this.log(`Skipping group ${group.friendly_name}: no supported member devices`);
          return [];
        }
        return [this.pairingEntry(group.friendly_name, group.id, devices[0], true, {
          uid: group.id.toString(),
          friendly_name: group.friendly_name,
          bridge_uid: bridge.getData().id,
          members: group.members,
          models: unique(devices.map((dev) => dev.definition?.model)),
          description: unique(devices.map((dev) => dev.definition?.description)),
        })];
      }));
    });
  }

};
