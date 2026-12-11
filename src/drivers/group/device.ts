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

import { Z2MDevice, Z2MGroup } from '../../types';
import Zigbee2MQTTDevice from '../Zigbee2MQTTDevice';

module.exports = class ZigbeeGroup extends Zigbee2MQTTDevice {
  listUpdateEvent = 'grouplistupdate' as const;
  zigbee2MqttType = 'Group';

  getDeviceInfo() {
    if (!this.bridge || !this.bridge.devices || !this.bridge.groups) {
      this.log('Bridge, device list or group list not ready yet');
      return null;
    }
    const allGroups = this.bridge.groups as Z2MGroup[];
    const allDevices = this.bridge.devices as Z2MDevice[];

    const groups = allGroups.filter((group) => group.id.toString() === this.settings.uid);
    const group = groups[0];
    if (!group) {
      this.log('Could not find group with id', this.settings.uid, 'in bridge groups');
      return null;
    }
    // A group can be published without members (empty group, or a group Zigbee2MQTT is still
    // writing), and getDeviceInfo must never throw: callers treat a member-less group the same as
    // one whose members are not interviewed yet.
    const members = (group.members || []).map((member: any) => member.ieee_address);
    const devices = allDevices
      .filter((dev: Z2MDevice) => dev.definition && dev.definition.exposes && members.includes(dev.ieee_address))
      // The capability mapping is derived from devices[0], so it must not depend on the order in
      // which Zigbee2MQTT happens to list the devices: re-pairing a member or a rebuilt Z2M
      // database would otherwise silently remap the whole group. ieee_address is stable per
      // device, so sorting on it keeps the same member in front for the life of the group.
      .sort((a: Z2MDevice, b: Z2MDevice) => a.ieee_address.localeCompare(b.ieee_address));

    return { type: 'group' as const, device: group, devices };
  }

};
