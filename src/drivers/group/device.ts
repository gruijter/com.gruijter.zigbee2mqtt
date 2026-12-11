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

import { groupMembers } from '../../utilities';
import Zigbee2MQTTDevice from '../Zigbee2MQTTDevice';

module.exports = class ZigbeeGroup extends Zigbee2MQTTDevice {
  listUpdateEvent = 'grouplistupdate' as const;
  zigbee2MqttType = 'Group';

  // A group can be published without members (empty, or still being written by Zigbee2MQTT): it
  // then has no devices, the same as a group whose members are not interviewed yet
  getDeviceInfo() {
    if (!this.bridge?.devices || !this.bridge.groups) {
      this.log('Bridge, device list or group list not ready yet');
      return null;
    }
    const group = this.bridge.groups.find((g) => g.id.toString() === this.settings.uid);
    if (!group) {
      this.log('Could not find group with id', this.settings.uid, 'in bridge groups');
      return null;
    }
    return { type: 'group' as const, device: group, devices: groupMembers(group, this.bridge.devices) };
  }

};
