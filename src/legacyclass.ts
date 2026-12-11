/* eslint-disable prefer-destructuring */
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

// The class mapping of app versions up to 3.4. Only used to tell whether an existing device still
// has the class the app gave it, so it can move to the new mapping without overriding a class the
// user chose. Remove once all devices have migrated.

import { Z2MDevice } from './types';
import { mapCapabilities } from './capabilitymap';

// Map Z2M device description to Homey class and icon. First hit is chosen.
// Format: '(part of) description': ['homeyClass', 'iconName']
const classIconMap: { [key: string]: [string, string] } = {
  'door sensor': ['sensor', 'contact.svg'],
  'contact sensor': ['sensor', 'contact.svg'],
  'radiator valve': ['thermostat', 'radiator_valve.svg'],
  thermostat: ['thermostat', 'thermostat.svg'],
  w100: ['thermostat', 'thermostat.svg'],
  'soil sensor': ['sensor', 'soil_sensor.svg'],
  'soil moisture': ['sensor', 'soil_sensor.svg'],
  'vibration sensor': ['sensor', 'vibration_sensor.svg'],
  'pressure sensor': ['sensor', 'vibration_sensor.svg'],
  'wireless switch': ['sensor', 'wireless_switch.svg'],
  'dimmer switch': ['sensor', 'wireless_switch.svg'],
  'on/off switch': ['sensor', 'wireless_switch.svg'],
  motion: ['sensor', 'motion.svg'],
  presence: ['sensor', 'motion.svg'],
  occupancy: ['sensor', 'motion.svg'],
  'human breathe': ['sensor', 'motion.svg'],
  'wall switch module': ['button', 'wireless_switch.svg'],
  'smart button': ['button', 'wireless_switch.svg'],
  // Model specific keys must stay above the generic keys below, or they get shadowed
  // (e.g. RODRET is described as a 'wireless dimmer/power switch' and would match 'dimmer')
  'tradfri shortcut': ['button', 'wireless_switch.svg'],
  rodret: ['button', 'wireless_switch.svg'],
  somrig: ['button', 'wireless_switch.svg'],
  '2 gang switch module': ['socket', '2gangswitch.svg'],
  '2 channel dimmer': ['light', '2gangdimmer.svg'],
  plug: ['socket', 'socket.svg'],
  bulb: ['light', 'light.svg'],
  gu10: ['light', 'light.svg'],
  e27: ['light', 'light.svg'],
  dimmer: ['light', 'light.svg'],
  bloom: ['light', 'light.svg'],
  lightstrip: ['light', 'light.svg'],
  'led controller': ['light', 'light.svg'],
  led: ['light', 'light.svg'],
  'hue go': ['light', 'light.svg'],
  'mec driver': ['light', 'light.svg'],
  fyrtur: ['windowcoverings', 'window_coverings.svg'],
  kadrilj: ['windowcoverings', 'window_coverings.svg'],
  praktlysing: ['windowcoverings', 'window_coverings.svg'],
  tredansen: ['windowcoverings', 'window_coverings.svg'],
  'cover mode': ['windowcoverings', 'window_coverings.svg'],
  curtain: ['windowcoverings', 'curtains.svg'],
  parasol: ['sensor', 'contact.svg'],
  twinguard: ['smokealarm', 'smoke_detector.svg'],
  smoke: ['smokealarm', 'smoke_detector.svg'],
  'air quality': ['sensor', 'smoke_detector.svg'],
  // Guards: these devices are named '... remote ...' but are not remotes. Keep above the 'remote' key
  outlet: ['socket', 'socket.svg'],
  'power switch': ['socket', 'socket.svg'],
  'pci e card': ['socket', 'socket.svg'],
  'gas lock': ['other', 'icon.svg'],
  // YOKIS MFP-UP is a wired pilot wire heating module: 'Remote module for pilot wire heating system'
  'pilot wire': ['heater', 'thermostat.svg'],
  'temperature probe': ['sensor', 'icon.svg'],
  'toggle switch': ['sensor', 'wireless_switch.svg'],
  keypad: ['button', 'wireless_switch.svg'],
  remote: ['remote', 'remote_control.svg'],
  'weather station': ['sensor', 'weather_station.svg'],
};

// Fallback map used when the description matches nothing in classIconMap above.
// Maps an exposed Z2M property to a Homey class and icon. First hit is chosen.
// Format: 'z2m property': ['homeyClass', 'iconName']
const propertyClassIconMap: { [key: string]: [string, string] } = {
  contact: ['sensor', 'contact.svg'],
  occupancy: ['sensor', 'motion.svg'],
  presence: ['sensor', 'motion.svg'],
  lock_state: ['lock', 'lock.svg'],
};

// Measurements a light itself can report. Any other measurement, such as CO2 or PM2.5, makes a
// device with a light expose a sensor with a status light, not a light.
const LIGHT_MEASUREMENTS = ['measure_power', 'measure_voltage', 'measure_current', 'measure_linkquality', 'measure_battery', 'measure_temperature.device'];

function measuresSomething(device: Z2MDevice) {
  return Object.values(mapCapabilities(device)).some((mapping) => mapping.homeyCapabilities
    .some((cap) => cap.startsWith('measure_') && !LIGHT_MEASUREMENTS.includes(cap)));
}

export default function legacyClassAndIcon(device: Z2MDevice) {
  let icon = 'icon.svg';
  let homeyClass = 'other';
  // Whether a description keyword matched at all. This cannot be derived from homeyClass, because
  // a guard entry may deliberately map to 'other' ('gas lock') and must then still suppress the
  // property fallback below, instead of being overwritten by it.
  let descriptionMatched = false;
  if (device.definition?.description) {
    const d = device.definition.description.toLowerCase();
    // Iterate in reverse order so that more specific matches (earlier in the map) take precedence
    Object.entries(classIconMap).reverse().forEach(([key, value]) => {
      if (d.includes(key.toLowerCase())) {
        icon = value[1];
        homeyClass = value[0];
        descriptionMatched = true;
      }
    });
  }
  // The description is free text and does not always contain a known keyword. The SONOFF
  // SNZB-04 is described as 'Contact sensor' and the ZY-M100-S_2 as 'Mini human breathe
  // sensor', so keyword-only matching leaves such devices as a class-less 'other' device.
  // Fall back to the exposed properties in that case.
  if (!descriptionMatched && device.definition?.exposes?.some((expose) => expose.type === 'light')
    && !measuresSomething(device)) {
    return { homeyClass: 'light', icon: 'light.svg' };
  }
  if (!descriptionMatched && device.definition?.exposes) {
    const properties = new Set<string>();
    device.definition.exposes.forEach((expose) => {
      if (expose.property) properties.add(expose.property);
      expose.features?.forEach((feature) => {
        if (feature.property) properties.add(feature.property);
      });
    });
    const match = Object.entries(propertyClassIconMap)
      .find(([property]) => properties.has(property));
    if (match) {
      homeyClass = match[1][0];
      icon = match[1][1];
    }
  }
  return { homeyClass, icon };
}
