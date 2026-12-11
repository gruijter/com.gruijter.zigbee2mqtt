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

import {
  zigbeeHerdsmanConverter, Z2MDevice, CapabilityMappings,
  CapabilityMapEntry,
  CapabilityMap,
  CapabilityConverters,
  SingleCapabilityMap,
} from './types';
import { hsToXy, xyYToHueSat } from './utilities';

/*
 * Capability Map
 * ==============
 * Maps Z2M exposes to Homey capabilities.
 * See https://www.zigbee2mqtt.io/guide/usage/exposes.html
 *
 * SYNTAX
 * ------
 * Each entry can be:
 *   - A static tuple/object
 *   - A function (expose) => tuple/object for dynamic mapping
 *
 * Single Capability (tuple):
 *   [homeyCapability, z2mToHomey, homeyToZ2m?]
 *   Example: brightness: ['dim', (v) => v / 254, (v) => ({ brightness: v * 254 })]
 *
 * Multi-Capability (object):
 *   {
 *     caps: ['cap1', 'cap2', ...],
 *     z2mToHomey: (z2mValue, z2mState) => ({ cap1: val1, cap2: val2, ... }),
 *     homeyToZ2m?: (values, getCapValue) => z2mPayload
 *   }
 *   Example: color maps to light_hue, light_saturation, light_mode
 *
 * NOTES
 * -----
 * - For custom/sub capabilities, create trigger flows in .homeycompose/flow/triggers
 * - For settable custom/sub capabilities, create action flows in .homeycompose/flow/actions
 * - Deliberately WITHOUT a trigger flow, do not add them:
 *     effect, effect.11   Z2M exposes these as SET only, so the value only changes when Homey
 *                         writes it and the trigger would echo our own flow action
 *     button.identify     the converter only ever yields false, so it cannot change
 *     last_seen           updates on every message from the device, a trigger would spam flows
 *     sensor              configuration only: which temperature sensor a thermostat uses
 * - The only file to modify to add device support is this capabilitymap
 */

// A binary expose as a Homey boolean, with the on and off values the expose itself declares: these
// differ per device ('ON', 'On', true, 'YES', 'open'). Not a binary expose: not mapped.
function binaryEntry(capability: string, settable = true): CapabilityMapEntry {
  return (expose) => {
    if (expose.type !== 'binary' || !expose.property) return null;
    const { property, value_on: on, value_off: off } = expose as zigbeeHerdsmanConverter.Binary & { property: string };
    const toHomey = (v: unknown) => v === on;
    return settable ? [capability, toHomey, (v) => ({ [property]: v ? on : off })] : [capability, toHomey];
  };
}

const capabilityMap: { [key: string]: CapabilityMapEntry } = {
  // Standard Homey Number capabilities
  current_heating_setpoint: ['target_temperature', (v) => Number(v), (v) => ({ current_heating_setpoint: Number(v) })],
  temperature: ['measure_temperature', (v) => Number(v)],
  occupied_heating_setpoint: ['target_temperature.local', (v) => Number(v), (v) => ({ occupied_heating_setpoint: Number(v) })],
  local_temperature: ['measure_temperature.local', (v) => Number(v)],
  frost_protection_temperature: ['target_temperature.frost_protection', (v) => Number(v), (v) => ({ frost_protection_temperature: Number(v) })],
  device_temperature: ['measure_temperature.device', (v) => Number(v)],
  internalTemperature: ['measure_temperature.internal', (v) => Number(v)],
  external_temperature: ['measure_temperature.external', (v) => Number(v), (v) => ({ external_temperature: Number(v) })],
  co: ['measure_co', (v) => Number(v)],
  carbon_monoxide_value: ['measure_co', (v) => Number(v)], // e.g. Nous E12
  co2: ['measure_co2', (v) => Number(v)],
  smoke_concentration: ['measure_pm1', (v) => Number(v)],
  pm10: ['measure_pm10', (v) => Number(v)],
  pm25: ['measure_pm25', (v) => Number(v)],
  humidity: ['measure_humidity', (v) => Number(v)],
  external_humidity: ['measure_humidity.external', (v) => Number(v), (v) => ({ external_humidity: Number(v) })],
  soil_moisture: ['measure_humidity.soil', (v) => Number(v)],
  pressure: ['measure_pressure', (v) => Number(v)],
  battery: ['measure_battery', (v) => Number(v)],
  power: ['measure_power', (v) => Number(v)],
  voltage: (exp) => [(exp as zigbeeHerdsmanConverter.Numeric)?.unit === 'V' ? 'measure_voltage' : 'measure_voltage_mv', (v) => Number(v)],
  current: ['measure_current', (v) => Number(v)],
  illuminance: ['measure_luminance', (v) => Number(v)],
  illuminance_lux: ['measure_luminance.lux', (v) => Number(v)],
  water_flow: ['measure_water', (v) => Number(v)],
  energy: ['meter_power', (v) => Number(v)],
  water_consumed: ['meter_water', (v) => Number(v)],
  position: ['windowcoverings_set', (v) => Number(v) / 100, (v) => ({ position: Number(v) * 100 })],
  tilt: ['windowcoverings_tilt_set', (v) => Number(v) / 100, (v) => ({ tilt: Number(v) * 100 })],
  valve_state: ['valve_state', (v) => Number(v), (v) => ({ valve_state: Number(v) * 100 })],
  target_distance: ['target_distance', (v) => Number(v)],
  wind_speed: ['measure_wind_strength', (v) => Number(v)],
  wind_direction: ['measure_wind_angle', (v) => Number(v)],
  gust_speed: ['measure_gust_strength', (v) => Number(v)],
  uv_index: ['measure_ultraviolet', (v) => Number(v)],
  precipitation: ['measure_rain', (v) => Number(v)],
  rain_rate: ['measure_rain_intensity', (v) => Number(v)],
  ac_frequency: ['measure_frequency', (v) => Number(v)],
  produced_energy: ['meter_power.exported', (v) => Number(v)],
  current_temperature: ['measure_temperature', (v) => Number(v)], // air conditioner adapters
  outdoor_temperature: ['measure_temperature.outdoor', (v) => Number(v)],
  pi_heating_demand: ['measure_heating_demand', (v) => Number(v)],
  unoccupied_heating_setpoint: ['target_temperature.unoccupied', (v) => Number(v), (v) => ({ unoccupied_heating_setpoint: Number(v) })],
  occupied_cooling_setpoint: ['target_temperature.cooling', (v) => Number(v), (v) => ({ occupied_cooling_setpoint: Number(v) })],
  temperature_1: ['measure_temperature.1', (v) => Number(v)],
  temperature_2: ['measure_temperature.2', (v) => Number(v)],
  temperature_3: ['measure_temperature.3', (v) => Number(v)],
  temperature_4: ['measure_temperature.4', (v) => Number(v)],
  temperature_5: ['measure_temperature.5', (v) => Number(v)],
  temperature_6: ['measure_temperature.6', (v) => Number(v)],
  temperature_7: ['measure_temperature.7', (v) => Number(v)],
  temperature_8: ['measure_temperature.8', (v) => Number(v)],
  power_a: ['measure_power.a', (v) => Number(v)],
  power_phase_a: ['measure_power.a', (v) => Number(v)],
  current_a: ['measure_current.a', (v) => Number(v)],
  current_phase_a: ['measure_current.a', (v) => Number(v)],
  voltage_a: ['measure_voltage.a', (v) => Number(v)],
  voltage_phase_a: ['measure_voltage.a', (v) => Number(v)],
  power_b: ['measure_power.b', (v) => Number(v)],
  power_phase_b: ['measure_power.b', (v) => Number(v)],
  current_b: ['measure_current.b', (v) => Number(v)],
  current_phase_b: ['measure_current.b', (v) => Number(v)],
  voltage_b: ['measure_voltage.b', (v) => Number(v)],
  voltage_phase_b: ['measure_voltage.b', (v) => Number(v)],
  power_c: ['measure_power.c', (v) => Number(v)],
  power_phase_c: ['measure_power.c', (v) => Number(v)],
  current_c: ['measure_current.c', (v) => Number(v)],
  current_phase_c: ['measure_current.c', (v) => Number(v)],
  voltage_c: ['measure_voltage.c', (v) => Number(v)],
  voltage_phase_c: ['measure_voltage.c', (v) => Number(v)],

  // Color light related number capabilities
  brightness: ['dim', (v) => Number(v) / 254, (v) => ({ brightness: Number(v) * 254 })],
  brightness_11: ['dim.11', (v) => Number(v) / 254, (v) => ({ brightness_11: Number(v) * 254 })],
  brightness_l1: ['dim.l1', (v) => Number(v) / 254, (v) => ({ brightness_l1: Number(v) * 254 })],
  brightness_l2: ['dim.l2', (v) => Number(v) / 254, (v) => ({ brightness_l2: Number(v) * 254 })],
  color_temp: ['light_temperature', (v) => (Number(v) - 153) / 347, (v) => ({ color_temp: 153 + Number(v) * 347 })],
  // Main panel of lights with a separate white and color light, such as the Aqara T1M ceiling light
  brightness_white: ['dim', (v) => Number(v) / 254, (v) => ({ brightness_white: Number(v) * 254 })],
  color_temp_white: ['light_temperature', (v) => (Number(v) - 153) / 347, (v) => ({ color_temp_white: 153 + Number(v) * 347 })],
  color_temp_11: ['light_temperature.11', (v) => (Number(v) - 153) / 347, (v) => ({ color_temp_11: 153 + Number(v) * 347 })],
  color: (expose) => {
    const isColorTemp = expose.name && expose.name.includes('color_temp');
    const hasTrueColor = expose.name === 'color_hs' || expose.name === 'color_xy'
      || (expose.features && expose.features.some((f: any) => ['x', 'y', 'hue', 'saturation'].includes(f.name)));

    if (isColorTemp || !hasTrueColor) return null;

    return {
      caps: ['light_hue', 'light_saturation', 'light_mode'],
      z2mToHomey: (colorObj, { color_mode: colorMode }: any) => {
        if (!colorObj) return null;
        const {
          hue, saturation, x, y,
        } = colorObj;

        let lightHue: number | undefined;
        let lightSaturation: number | undefined;

        if (x !== undefined && y !== undefined) {
          const hsFromXy = xyYToHueSat(x, y);
          lightHue = hsFromXy.hue / 360;
          lightSaturation = hsFromXy.saturation / 100;
        } else {
          lightHue = hue !== undefined ? hue / 360 : undefined;
          lightSaturation = saturation !== undefined ? saturation / 100 : undefined;
        }

        return {
          light_hue: lightHue,
          light_saturation: lightSaturation,
          light_mode: colorMode === 'color_temp' ? 'temperature' : 'color',
        };
      },
      homeyToZ2m: (values) => {
        const lightMode = values.light_mode;
        if (lightMode === 'temperature') return null;

        if (expose.name === 'color_hs') {
          return {
            color: {
              hue: values.light_hue * 360,
              saturation: values.light_saturation * 100,
            },
          };
        }
        const { x, y } = hsToXy(values.light_hue, values.light_saturation);
        return { color: { x, y } };
      },
    };
  },

  // Air Quality capabilities
  voc: ['measure_tvoc', (v) => Number(v)],
  voc_index: ['measure_tvoc_index', (v) => Number(v)],
  aqi: ['measure_aqi', (v) => Number(v)],

  // Standard Homey Boolean capabilities
  // handle different Z2M state scenario's
  state: (expose) => {
    if (expose.type === 'enum' && expose.values?.includes('OPEN')) {
      return ['windowcoverings_state',
        (v) => {
          if (v === 'OPEN') return 'up';
          if (v === 'CLOSE') return 'down';
          return 'idle';
        },
        (v) => {
          let state = 'STOP';
          if (v === 'up') state = 'OPEN';
          if (v === 'down') state = 'CLOSE';
          return { state };
        },
      ];
    }
    // Door locks expose their lock state as a binary with value_on 'LOCK' / value_off 'UNLOCK'
    if (expose.type === 'binary' && expose.value_on === 'LOCK' && expose.value_off === 'UNLOCK') {
      return ['locked', (v) => v === 'LOCK', (v) => ({ state: v ? 'LOCK' : 'UNLOCK' })];
    }
    // An enum state without ON, e.g. working/idle on the Aqara W500 (#94), gets the generic enum mapping
    if (expose.type === 'enum' && !expose.values?.includes('ON')) return null;
    return ['onoff', (v) => v === 'ON', (v) => ({ state: v ? 'ON' : 'OFF' })];
  },
  state_white: ['onoff', (v) => v === 'ON', (v) => ({ state_white: v ? 'ON' : 'OFF' })],
  state_11: ['onoff.11', (v) => v === 'ON', (v) => ({ state_11: v ? 'ON' : 'OFF' })],
  state_l1: ['onoff.l1', (v) => v === 'ON', (v) => ({ state_l1: v ? 'ON' : 'OFF' })],
  state_l2: ['onoff.l2', (v) => v === 'ON', (v) => ({ state_l2: v ? 'ON' : 'OFF' })],
  state_l3: ['onoff.l3', (v) => v === 'ON', (v) => ({ state_l3: v ? 'ON' : 'OFF' })],
  state_l4: ['onoff.l4', (v) => v === 'ON', (v) => ({ state_l4: v ? 'ON' : 'OFF' })],
  state_left: ['onoff.left', (v) => v === 'ON', (v) => ({ state_left: v ? 'ON' : 'OFF' })],
  state_center: ['onoff.center', (v) => v === 'ON', (v) => ({ state_center: v ? 'ON' : 'OFF' })],
  state_right: ['onoff.right', (v) => v === 'ON', (v) => ({ state_right: v ? 'ON' : 'OFF' })],
  state_top: ['onoff.top', (v) => v === 'ON', (v) => ({ state_top: v ? 'ON' : 'OFF' })],
  state_bottom: ['onoff.bottom', (v) => v === 'ON', (v) => ({ state_bottom: v ? 'ON' : 'OFF' })],
  state_center_left: ['onoff.center_left', (v) => v === 'ON', (v) => ({ state_center_left: v ? 'ON' : 'OFF' })],
  state_l5: binaryEntry('onoff.l5'),
  state_l6: binaryEntry('onoff.l6'),
  state_l7: binaryEntry('onoff.l7'),
  state_l8: binaryEntry('onoff.l8'),
  state_l9: binaryEntry('onoff.l9'),
  state_1: binaryEntry('onoff.1'),
  state_2: binaryEntry('onoff.2'),
  state_3: binaryEntry('onoff.3'),
  state_4: binaryEntry('onoff.4'),
  state_5: binaryEntry('onoff.5'),
  state_6: binaryEntry('onoff.6'),
  state_7: binaryEntry('onoff.7'),
  state_8: binaryEntry('onoff.8'),
  eco_mode: binaryEntry('onoff.eco'),
  window_open: binaryEntry('alarm_generic.open_window', false),
  state_center_right: ['onoff.center_right', (v) => v === 'ON', (v) => ({ state_center_right: v ? 'ON' : 'OFF' })],
  backlight_mode: ['onoff.backlight', (v) => v === 'ON', (v) => ({ backlight_mode: v ? 'ON' : 'OFF' })],
  indicator: ['onoff.indicator', (v) => v === 'ON', (v) => ({ indicator: v ? 'ON' : 'OFF' })], // TuYa ZG-204ZM presence sensor
  heartbeat: ['onoff.heartbeat', (v) => v === 'ON', (v) => ({ heartbeat: v ? 'ON' : 'OFF' })], // Bosch TwinGuard
  pre_alarm: ['onoff.pre_alarm', (v) => v === 'ON', (v) => ({ pre_alarm: v ? 'ON' : 'OFF' })], // Bosch TwinGuard
  self_test: ['onoff.self_test', (v) => v === 'ON', (v) => ({ self_test: v ? 'ON' : 'OFF' })], // Bosch TwinGuard
  open_window: ['alarm_generic.open_window', (v) => v === 'ON'],
  identify: ['button.identify', (v) => v === 'NEVER_PUBLISHED', (v) => ({ identify: v ? 'identify' : 'identify' })],
  thermostat_mode: ['onoff.thermostat_mode', (v) => v === 'ON', (v) => ({ thermostat_mode: v ? 'ON' : 'OFF' })],

  device_fault: ['alarm_problem', (v) => v],
  vibration: ['alarm_vibration', (v) => v],
  gas: ['alarm_gas', (v) => v],
  occupancy: ['alarm_occupancy', (v) => v],
  mmwave_area1_occupancy: ['alarm_occupancy.area1', (v) => v],
  mmwave_area2_occupancy: ['alarm_occupancy.area2', (v) => v],
  mmwave_area3_occupancy: ['alarm_occupancy.area3', (v) => v],
  mmwave_area4_occupancy: ['alarm_occupancy.area4', (v) => v],
  presence: ['alarm_presence', (v) => v],
  pir_detection: ['alarm_motion', (v) => v],
  contact: ['alarm_contact', (v) => !v],
  carbon_monoxide: ['alarm_co', (v) => v],
  tamper: ['alarm_tamper', (v) => v],
  smoke: ['alarm_smoke', (v) => v],
  water_leak: ['alarm_water', (v) => v],
  rain: ['alarm_water.rain', (v) => v],
  rain_status: ['alarm_rain', (v) => v],
  water_warning: ['alarm_water.warning', (v) => v === 'alarm'],
  battery_low: ['alarm_battery', (v) => v],
  lock: ['locked', (v) => v, (v) => ({ lock: v ? 'LOCK' : 'UNLOCK' })],
  child_lock: ['locked.child', (v) => v === 'LOCK', (v) => ({ child_lock: v ? 'LOCK' : 'UNLOCK' })],
  hooks_lock: ['locked.hooks', (v) => v === 'LOCK', (v) => ({ hooks_lock: v ? 'LOCK' : 'UNLOCK' })],
  hand_open: ['locked.hand_open', (v) => v === 'OFF', (v) => ({ hand_open: v ? 'OFF' : 'ON' })], // Aqara Curtain driver E1
  garage_door_contact: ['garagedoor_closed', (v) => v],

  // Custom number capabilities
  linkquality: ['measure_linkquality', (v) => Number(v)],
  strength: ['meter_strength', (v) => Number(v)],
  angle_x: ['meter_angle_x', (v) => Number(v)],
  angle_y: ['meter_angle_y', (v) => Number(v)],
  angle_z: ['meter_angle_z', (v) => Number(v)],
  x_axis: ['meter_axis_x', (v) => Number(v)],
  y_axis: ['meter_axis_y', (v) => Number(v)],
  z_axis: ['meter_axis_z', (v) => Number(v)],
  action_group: ['action_group', (v) => Number(v)],
  action_level: ['action_level', (v) => Number(v)],
  // Raw Z2M value; scale differs per fromZigbee converter (transtime or transtime/100), so no fixed unit here
  action_transition_time: ['action_transition_time', (v) => Number(v)],

  // Custom string capabilities
  action: ['action', (v) => (v || '').toString()],
  last_seen: ['last_seen', (v, state, device) => {
    if (!v) return '';
    const parsedValue = (typeof v === 'string' && /^\d+$/.test(v)) ? Number(v) : v;
    const date = new Date(parsedValue);
    if (Number.isNaN(date.getTime())) return v.toString();

    let timeZone = 'UTC';
    try {
      if (device?.homey?.clock) {
        timeZone = device.homey.clock.getTimezone() || 'UTC';
      }
    } catch {
      // fallback to UTC
    }

    try {
      const formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });

      const parts = formatter.formatToParts(date);
      const dd = parts.find((p) => p.type === 'day')?.value || '00';
      const mm = parts.find((p) => p.type === 'month')?.value || '00';
      const hh = parts.find((p) => p.type === 'hour')?.value || '00';
      const min = parts.find((p) => p.type === 'minute')?.value || '00';

      return `${dd}-${mm} ${hh}:${min}`;
    } catch {
      // Fallback if Intl.DateTimeFormat fails
      const day = date.getDate().toString().padStart(2, '0');
      const month = (date.getMonth() + 1).toString().padStart(2, '0');
      const hours = date.getHours().toString().padStart(2, '0');
      const minutes = date.getMinutes().toString().padStart(2, '0');
      return `${day}-${month} ${hours}:${minutes}`;
    }
  }],
  running_state: ['running_state', (v) => (v || '').toString()],
  motion_state: ['motion_state', (v) => (v || '').toString()],
  siren_state: ['siren_state', (v) => (v || '').toString()],
  weather_condition: ['weather_condition', (v) => (v || '').toString()],

  // Custom settable ENUM capabilities
  battery_state: ['battery_state', (v) => v],
  preset: ['preset', (v) => v, (v) => ({ preset: v })], // ["auto", "manual", "holiday"]
  power_on_behavior: ['power_on_behavior', (v) => v, (v) => ({ power_on_behavior: v })], // [off, on, toggle, previous]
  power_on_behavior_11: ['power_on_behavior.11', (v) => v, (v) => ({ power_on_behavior_11: v })], // [off, on, toggle, previous]
  color_power_on_behavior: ['color_power_on_behavior', (v) => v, (v) => ({ color_power_on_behavior: v })], // [initial, previous, cutomized]
  power_outage_memory: ['power_outage_memory', (v) => v, (v) => ({ power_outage_memory: v })], // [off, on, restore]
  indicator_mode: ['indicator_mode', (v) => v, (v) => ({ indicator_mode: v })], // [off, off/on, on/off, on]
  switch_type: ['switch_type', (v) => v, (v) => ({ switch_type: v })], // [toggle, state, momentary]
  switch_type_l1: ['switch_type.l1', (v) => v, (v) => ({ switch_type_l1: v })], // [toggle, state, momentary]
  switch_type_l2: ['switch_type.l2', (v) => v, (v) => ({ switch_type_l2: v })], // [toggle, state, momentary]
  switch_type_left: ['switch_type.left', (v) => v, (v) => ({ switch_type_left: v })], // [toggle, state, momentary]
  switch_type_center: ['switch_type.center', (v) => v, (v) => ({ switch_type_center: v })], // [toggle, state, momentary]
  switch_type_right: ['switch_type.right', (v) => v, (v) => ({ switch_type_right: v })], // [toggle, state, momentary]
  switch_type_top: ['switch_type.top', (v) => v, (v) => ({ switch_type_top: v })], // [toggle, state, momentary]
  switch_type_bottom: ['switch_type.bottom', (v) => v, (v) => ({ switch_type_bottom: v })], // [toggle, state, momentary]
  switch_type_center_left: ['switch_type.center_left', (v) => v, (v) => ({ switch_type_center_left: v })], // [toggle, state, momentary]
  switch_type_center_right: ['switch_type.center_right', (v) => v, (v) => ({ switch_type_center_right: v })], // [toggle, state, momentary]
  system_mode: ['system_mode', (v) => v, (v) => ({ system_mode: v })], // thermostats
  fan_mode: ['fan_mode', (v) => v, (v) => ({ fan_mode: v })],
  sensor: ['sensor', (v) => v, (v) => ({ sensor: v })], // ["IN", "AL", "OU"]  // thermostats and mmWave presence
  effect: ['effect', (v) => v, (v) => ({ effect: v })], // [blink, breathe, okay, channel_change, finish_effect, stop_effect]
  effect_11: ['effect.11', (v) => v, (v) => ({ effect_11: v })], // [blink, breathe, okay, channel_change, finish_effect, stop_effect]
  alarm: ['alarm_sound', (v) => v, (v) => ({ alarm: v })], // [stop, pre_alarm, fire, burglar]
  sensitivity: ['sensitivity', (v) => v, (v) => ({ sensitivity: v })], // [low, medium, high]
  motion_sensitivity: ['sensitivity.motion', (v) => v, (v) => ({ motion_sensitivity: v })], // [low, medium, high]
  pilot_wire_mode: ['pilot_wire_mode', (v) => v, (v) => ({ pilot_wire_mode: v })], // [comfort, eco, frost_protection, off, comfort_-1, comfort_-2]
  // a read only one falls back to the generic status
  mode: (expose) => (expose.access & 2 ? ['mode', (v) => v, (v) => ({ mode: v })] : null), // e.g. airco [heat, cool, auto, dry, fan_only]
  programming_operation_mode: (expose) => (expose.access & 2
    ? ['programming_operation_mode', (v) => v, (v) => ({ programming_operation_mode: v })] : null), // [setpoint, schedule, eco]
  // Energy meters such as the LiXee ZLinky (#81)
  current_summ_delivered: ['meter_power', (v) => Number(v)],
  current_summ_received: ['meter_power.exported', (v) => Number(v)],
  current_tier1_summ_delivered: ['meter_power.tier1', (v) => Number(v)],
  current_tier2_summ_delivered: ['meter_power.tier2', (v) => Number(v)],
  current_tier3_summ_delivered: ['meter_power.tier3', (v) => Number(v)],
  current_tier4_summ_delivered: ['meter_power.tier4', (v) => Number(v)],
  current_tier5_summ_delivered: ['meter_power.tier5', (v) => Number(v)],
  current_tier6_summ_delivered: ['meter_power.tier6', (v) => Number(v)],
  current_tier7_summ_delivered: ['meter_power.tier7', (v) => Number(v)],
  current_tier8_summ_delivered: ['meter_power.tier8', (v) => Number(v)],
  current_tier9_summ_delivered: ['meter_power.tier9', (v) => Number(v)],
  current_tier10_summ_delivered: ['meter_power.tier10', (v) => Number(v)],
  active_power: ['measure_power', (v) => Number(v)],
  active_power_ph_b: ['measure_power.b', (v) => Number(v)],
  active_power_ph_c: ['measure_power.c', (v) => Number(v)],
  rms_voltage: ['measure_voltage', (v) => Number(v)],
  rms_voltage_ph_b: ['measure_voltage.b', (v) => Number(v)],
  rms_voltage_ph_c: ['measure_voltage.c', (v) => Number(v)],
  rms_current: ['measure_current', (v) => Number(v)],
  rms_current_ph_b: ['measure_current.b', (v) => Number(v)],
  rms_current_ph_c: ['measure_current.c', (v) => Number(v)],
  apparent_power: ['measure_apparent_power', (v) => Number(v)],
  apparent_power_ph_b: ['measure_apparent_power.b', (v) => Number(v)],
  apparent_power_ph_c: ['measure_apparent_power.c', (v) => Number(v)],
  total_apparent_power: ['measure_apparent_power.total', (v) => Number(v)],
  power_factor: ['measure_power_factor', (v) => Number(v)],
  power_l1: ['measure_power.l1', (v) => Number(v)],
  energy_l1: ['meter_power.l1', (v) => Number(v)],
  voltage_l1: ['measure_voltage.l1', (v) => Number(v)],
  current_l1: ['measure_current.l1', (v) => Number(v)],
  power_l2: ['measure_power.l2', (v) => Number(v)],
  energy_l2: ['meter_power.l2', (v) => Number(v)],
  voltage_l2: ['measure_voltage.l2', (v) => Number(v)],
  current_l2: ['measure_current.l2', (v) => Number(v)],
  power_l3: ['measure_power.l3', (v) => Number(v)],
  energy_l3: ['meter_power.l3', (v) => Number(v)],
  voltage_l3: ['measure_voltage.l3', (v) => Number(v)],
  current_l3: ['measure_current.l3', (v) => Number(v)],
  temperature_l1: ['measure_temperature.l1', (v) => Number(v)],
  temperature_l2: ['measure_temperature.l2', (v) => Number(v)],
  temperature_l3: ['measure_temperature.l3', (v) => Number(v)],
  temperature_l4: ['measure_temperature.l4', (v) => Number(v)],
  temperature_l5: ['measure_temperature.l5', (v) => Number(v)],
  temperature_l6: ['measure_temperature.l6', (v) => Number(v)],
  temperature_l7: ['measure_temperature.l7', (v) => Number(v)],
  temperature_l8: ['measure_temperature.l8', (v) => Number(v)],
  temperature_l9: ['measure_temperature.l9', (v) => Number(v)],
  temperature_l10: ['measure_temperature.l10', (v) => Number(v)],
  temperature_l11: ['measure_temperature.l11', (v) => Number(v)],
  temperature_l12: ['measure_temperature.l12', (v) => Number(v)],
  temperature_l13: ['measure_temperature.l13', (v) => Number(v)],
  temperature_l14: ['measure_temperature.l14', (v) => Number(v)],
  temperature_l15: ['measure_temperature.l15', (v) => Number(v)],
  local_temperature_l1: ['measure_temperature.l1', (v) => Number(v)],
  local_temperature_l2: ['measure_temperature.l2', (v) => Number(v)],
  local_temperature_l3: ['measure_temperature.l3', (v) => Number(v)],
  local_temperature_l4: ['measure_temperature.l4', (v) => Number(v)],
  local_temperature_l5: ['measure_temperature.l5', (v) => Number(v)],
  local_temperature_l6: ['measure_temperature.l6', (v) => Number(v)],
  local_temperature_l7: ['measure_temperature.l7', (v) => Number(v)],
  local_temperature_l8: ['measure_temperature.l8', (v) => Number(v)],
  local_temperature_l9: ['measure_temperature.l9', (v) => Number(v)],
  local_temperature_l10: ['measure_temperature.l10', (v) => Number(v)],
  local_temperature_l11: ['measure_temperature.l11', (v) => Number(v)],
  local_temperature_l12: ['measure_temperature.l12', (v) => Number(v)],
  local_temperature_l13: ['measure_temperature.l13', (v) => Number(v)],
  local_temperature_l14: ['measure_temperature.l14', (v) => Number(v)],
  local_temperature_l15: ['measure_temperature.l15', (v) => Number(v)],
  humidity_0: ['measure_humidity.0', (v) => Number(v)],
  humidity_1: ['measure_humidity.1', (v) => Number(v)],
  humidity_2: ['measure_humidity.2', (v) => Number(v)],
  humidity_3: ['measure_humidity.3', (v) => Number(v)],
  humidity_4: ['measure_humidity.4', (v) => Number(v)],
  humidity_5: ['measure_humidity.5', (v) => Number(v)],
  humidity_6: ['measure_humidity.6', (v) => Number(v)],
  humidity_7: ['measure_humidity.7', (v) => Number(v)],
  humidity_8: ['measure_humidity.8', (v) => Number(v)],
  humidity_9: ['measure_humidity.9', (v) => Number(v)],
  humidity_10: ['measure_humidity.10', (v) => Number(v)],
  humidity_11: ['measure_humidity.11', (v) => Number(v)],
  humidity_12: ['measure_humidity.12', (v) => Number(v)],
  humidity_13: ['measure_humidity.13', (v) => Number(v)],
  humidity_14: ['measure_humidity.14', (v) => Number(v)],
  humidity_15: ['measure_humidity.15', (v) => Number(v)],
  humidity_l1: ['measure_humidity.l1', (v) => Number(v)],
  humidity_l2: ['measure_humidity.l2', (v) => Number(v)],
  humidity_l3: ['measure_humidity.l3', (v) => Number(v)],
  humidity_l4: ['measure_humidity.l4', (v) => Number(v)],
  humidity_l5: ['measure_humidity.l5', (v) => Number(v)],
  humidity_l6: ['measure_humidity.l6', (v) => Number(v)],
  illuminance_2: ['measure_luminance.2', (v) => Number(v)],
  illuminance_3: ['measure_luminance.3', (v) => Number(v)],
  illuminance_l1: ['measure_luminance.l1', (v) => Number(v)],
  pressure_1: ['measure_pressure.1', (v) => Number(v)],
  pressure_2: ['measure_pressure.2', (v) => Number(v)],
  pressure_l1: ['measure_pressure.l1', (v) => Number(v)],
  occupancy_1: binaryEntry('alarm_occupancy.area1', false),
  occupancy_2: binaryEntry('alarm_occupancy.area2', false),
  occupancy_3: binaryEntry('alarm_occupancy.area3', false),
  occupancy_4: binaryEntry('alarm_occupancy.area4', false),
  occupancy_5: binaryEntry('alarm_occupancy.area5', false),
  occupancy_6: binaryEntry('alarm_occupancy.area6', false),
  occupancy_7: binaryEntry('alarm_occupancy.area7', false),
  occupancy_8: binaryEntry('alarm_occupancy.area8', false),
  occupancy_9: binaryEntry('alarm_occupancy.area9', false),
  occupancy_10: binaryEntry('alarm_occupancy.area10', false),
  dew_point: ['measure_temperature.dew_point', (v) => Number(v)],
  pm1: ['measure_pm1', (v) => Number(v)],
  noise: (exp) => (exp.type === 'numeric' ? ['measure_noise', (v) => Number(v)] : null),
  // Homey's air quality capabilities are in µg/m³, the unit shown follows Z2M
  formaldehyde: ['measure_ch2o', (v) => Number(v)],
  ozone: ['measure_o3', (v) => Number(v)],
  nox_index: ['measure_nox', (v) => Number(v)],
  vpd: ['measure_vpd', (v) => Number(v)],
};

// Z2M marks settings with category 'config'. Those are set in the Zigbee2MQTT frontend and get no
// capability, except the properties listed here.
const configAllowList: string[] = [
  'child_lock', // useful in flows
  'state', // some devices mark their main switch as a setting, e.g. the _TZE204_3regm3h6 heater
  'effect', // Aqara T1M RGB effect (#95)
];

// Define the skip map for specific device models (model name -> capabilities to skip)
const propertySkipMap: { [model: string]: string[] } = {
  DJT11LM: ['sensitivity'],
  // 'OTHERDEVICE': ['some_property', 'another_property'],
};

// Define the add map for specific device models (model name -> exposes to add)
const propertyAddMap: { [model: string]: zigbeeHerdsmanConverter.Expose[] } = {
  'ICZB-RM11S': [
    {
      access: 1,
      name: 'action group',
      property: 'action_group',
      type: 'numeric',
      unit: '',
    } as zigbeeHerdsmanConverter.Numeric,
  ],
};

/*------------------------------------------------------------------------*/
/* Enums without a manual mapping
/*------------------------------------------------------------------------*/

export interface FlowEnum {
  property: string;
  label: string;
  values: (string | number)[];
  readable: boolean;
  settable: boolean;
}

// An enum the generic flow cards can offer: not a setting (Z2M category 'config'), not the action
// of a button (it has its own cards) and not inside a composite, so its value is a top level
// property of the state
function isFlowEnum(expose: zigbeeHerdsmanConverter.Expose, parentType?: string): boolean {
  const exp = expose as any;
  return exp.type === 'enum' && !!exp.property && Array.isArray(exp.values)
    && exp.category !== 'config' && exp.property !== 'action'
    && parentType !== 'composite' && parentType !== 'list';
}

/**
 * The enums of a device for the generic flow cards, manually mapped ones included.
 */
export function flowEnums(device: Z2MDevice): FlowEnum[] {
  const enums: FlowEnum[] = [];
  const add = (expose: zigbeeHerdsmanConverter.Expose, parentType?: string) => {
    if (expose.type !== 'composite' && expose.type !== 'list') {
      expose.features?.forEach((feature) => add(feature, expose.type));
    }
    if (!isFlowEnum(expose, parentType) || enums.some((e) => e.property === expose.property)) return;
    const exp = expose as any;
    enums.push({
      property: exp.property,
      label: exp.label || exp.name.replace(/_/g, ' ').replace(/^./, (c: string) => c.toUpperCase()),
      values: exp.values,
      readable: (exp.access & 1) === 1,
      settable: (exp.access & 2) === 2,
    });
  };
  device.definition?.exposes?.forEach((expose) => add(expose));
  return enums;
}

// Readable enums without a manual mapping. 'off' plus one other value is a switch; any other
// settable enum is nearly always a setting, so it only gets the flow cards. The rest is shown as text.
function genericEnumEntry(expose: zigbeeHerdsmanConverter.Expose, parentType?: string): CapabilityMapEntry | null {
  if (!isFlowEnum(expose, parentType) || !(expose.access & 1)) return null;
  const { property, values } = expose as zigbeeHerdsmanConverter.Enum & { property: string };
  const suffix = property.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (!(expose.access & 2)) {
    return [`enum_state.${suffix}`, (v) => (v === undefined || v === null ? null : String(v))];
  }
  if (values.length === 2 && values.includes('off')) {
    const on = values.find((value) => value !== 'off');
    return [`onoff.${suffix}`, (v) => v === on, (v) => ({ [property]: v ? on : 'off' })];
  }
  return null;
}

// Whether the capability map has an entry that maps this expose
function manualEntryApplies(z2mProperty: string, expose: zigbeeHerdsmanConverter.Expose): boolean {
  const entry = capabilityMap[z2mProperty];
  return !!entry && (typeof entry !== 'function' || !!entry(expose));
}

// The Homey capability for a measurement in this Z2M unit
const unitCapabilities: { [unit: string]: string } = {
  mW: 'measure_power',
  mWt: 'measure_power',
  W: 'measure_power',
  kW: 'measure_power',
  Wh: 'meter_power',
  kWh: 'meter_power',
  MWh: 'meter_power',
  mV: 'measure_voltage',
  V: 'measure_voltage',
  volt: 'measure_voltage',
  Volt: 'measure_voltage',
  kV: 'measure_voltage',
  mA: 'measure_current',
  A: 'measure_current',
  VA: 'measure_apparent_power',
  kVA: 'measure_apparent_power',
  '°C': 'measure_temperature',
  '℃': 'measure_temperature',
  '°F': 'measure_temperature',
  Hz: 'measure_frequency',
  lx: 'measure_luminance',
  Lx: 'measure_luminance',
  dB: 'measure_noise',
  dBA: 'measure_noise',
  Pa: 'measure_pressure',
  hPa: 'measure_pressure',
  mbar: 'measure_pressure',
  kPa: 'measure_pressure',
  bar: 'measure_pressure',
  psi: 'measure_pressure',
  mm: 'measure_distance',
  cm: 'measure_distance',
  m: 'measure_distance',
  km: 'measure_distance',
  pH: 'measure_ph',
};

// A unit alone can mean several things, e.g. ppm is CO2, CO or VOC. With these words in its name a
// value gets the Homey capability that fits. The first rule that matches wins.
const namedNumbers: { name: RegExp, units: string[], capability: string }[] = [
  { name: /co2/, units: ['ppm'], capability: 'measure_co2' },
  { name: /carbon_monoxide|^co(_|$)/, units: ['ppm'], capability: 'measure_co' },
  { name: /tvoc|volatile_organic/, units: ['ppb', 'ppm', 'µg/m³', 'μg/m³', 'mg/m³'], capability: 'measure_tvoc' },
  { name: /formaldehyd|hcho|ch2o/, units: ['ppb', 'ppm', 'µg/m³', 'μg/m³', 'mg/m³'], capability: 'measure_ch2o' },
  { name: /^batt/, units: ['%'], capability: 'measure_battery' },
  { name: /humidity/, units: ['%'], capability: 'measure_humidity' },
  { name: /moisture/, units: ['%'], capability: 'measure_moisture' },
  { name: /heating_demand/, units: ['%'], capability: 'measure_heating_demand' },
  { name: /power_factor/, units: ['%', '-', ''], capability: 'measure_power_factor' },
  { name: /reactive/, units: ['var', 'VAR', 'VAr', 'kvar', 'kVAr'], capability: 'measure_reactive_power' },
  { name: /reactive/, units: ['varh', 'VArh', 'kvarh', 'kVArh'], capability: 'meter_reactive_energy' },
  { name: /flow_rate|water_current/, units: ['L/min', 'L/h', 'm³/h'], capability: 'measure_water' },
  { name: /water_total|water_consumed$/, units: ['L', 'm³'], capability: 'meter_water' },
  { name: /^weight/, units: ['g'], capability: 'measure_weight' },
  { name: /^uv/, units: ['', '-', 'UVI'], capability: 'measure_ultraviolet' },
  { name: /velocity|speed/, units: ['m/s'], capability: 'measure_speed' },
];

// A read only on/off with one of these words in its name is that Homey alarm. The first one that
// matches wins; other alarm words give a generic alarm, anything else a status.
const namedAlarms: { name: RegExp, capability: string }[] = [
  { name: /leak|water_sensor|^water$|water_condition/, capability: 'alarm_water' },
  { name: /smoke/, capability: 'alarm_smoke' },
  { name: /carbon_monoxide/, capability: 'alarm_co' },
  { name: /co2/, capability: 'alarm_co2' },
  { name: /gas/, capability: 'alarm_gas' },
  { name: /tamper/, capability: 'alarm_tamper' },
  { name: /battery_low|battery_status/, capability: 'alarm_battery' },
  { name: /occupancy/, capability: 'alarm_occupancy' },
  { name: /motion/, capability: 'alarm_motion' },
  { name: /noise/, capability: 'alarm_noise' },
  { name: /^heat$|high_temperature/, capability: 'alarm_heat' },
  { name: /fault|error/, capability: 'alarm_problem' },
];
const alarmWords = /alarm|overload|warning|sos/;

// A value the generic mapping and flow cards can use: no setting or diagnostic (Z2M category), not
// the action of a button (it has its own cards) and not inside a composite, so its value is a top
// level property of the state
function isFlowValue(expose: zigbeeHerdsmanConverter.Expose, parentType?: string): boolean {
  const exp = expose as any;
  return ['numeric', 'binary', 'text'].includes(exp.type) && !!exp.property && !exp.category
    && exp.property !== 'action' && parentType !== 'composite' && parentType !== 'list';
}

const capabilitySuffix = (property: string) => property.toLowerCase().replace(/[^a-z0-9_]/g, '_');

// Read only values that are no use as a capability, so the generic mapping skips them
const genericSkipList: RegExp[] = [
  /^schedule_/, // the weekly schedule of a thermostat, one text per day, e.g. the TV02
  /^pmtsd_from_w100_data$/, // raw data of the Aqara W100
];

// Read only values without a manual mapping. A setting is settable, so it only gets the flow cards.
function genericValueEntry(expose: zigbeeHerdsmanConverter.Expose, parentType?: string): CapabilityMapEntry | null {
  if (!isFlowValue(expose, parentType) || !(expose.access & 1) || (expose.access & 2)) return null;
  if (genericSkipList.some((pattern) => pattern.test(expose.property.toLowerCase()))) return null;
  const exp = expose as any;
  const suffix = capabilitySuffix(exp.property);
  const name = exp.property.toLowerCase();
  if (exp.type === 'numeric') {
    const named = namedNumbers.find((rule) => rule.name.test(name) && rule.units.includes(exp.unit ?? ''));
    const capability = named?.capability ?? unitCapabilities[exp.unit] ?? 'measure_value';
    return [`${capability}.${suffix}`, (v) => (v === undefined || v === null ? null : Number(v))];
  }
  if (exp.type === 'binary') {
    const named = namedAlarms.find((rule) => rule.name.test(name));
    const capability = named?.capability ?? (alarmWords.test(name) ? 'alarm_generic' : 'binary_state');
    return [`${capability}.${suffix}`, (v) => (v === undefined || v === null ? null : v === exp.value_on)];
  }
  return [`text_state.${suffix}`, (v) => (v === undefined || v === null ? null : String(v))];
}

export interface FlowValue {
  property: string;
  label: string;
  type: 'numeric' | 'binary' | 'text';
  unit?: string;
  min?: number;
  max?: number;
  valueOn?: unknown;
  valueOff?: unknown;
  readable: boolean;
  settable: boolean;
}

/**
 * The numbers, on/offs and texts of a device for the generic flow cards, manually mapped ones included.
 */
export function flowValues(device: Z2MDevice): FlowValue[] {
  const values: FlowValue[] = [];
  const add = (expose: zigbeeHerdsmanConverter.Expose, parentType?: string) => {
    if (expose.type !== 'composite' && expose.type !== 'list') {
      expose.features?.forEach((feature) => add(feature, expose.type));
    }
    if (!isFlowValue(expose, parentType) || values.some((v) => v.property === expose.property)) return;
    const exp = expose as any;
    values.push({
      property: exp.property,
      label: exp.label || exp.name.replace(/_/g, ' ').replace(/^./, (c: string) => c.toUpperCase()),
      type: exp.type,
      unit: exp.unit,
      min: exp.value_min,
      max: exp.value_max,
      valueOn: exp.value_on,
      valueOff: exp.value_off,
      readable: (exp.access & 1) === 1,
      settable: (exp.access & 2) === 2,
    });
  };
  device.definition?.exposes?.forEach((expose) => add(expose));
  return values;
}

// A manual mapping always wins over the generic one
function findCapabilityEntry(
  z2mProperty: string,
  expose: zigbeeHerdsmanConverter.Expose,
  parentType?: string,
): CapabilityMapEntry | null {
  return manualEntryApplies(z2mProperty, expose)
    ? capabilityMap[z2mProperty]
    : genericEnumEntry(expose, parentType) ?? genericValueEntry(expose, parentType);
}

/**
 * Whether the property is mapped by the generic enum mapping instead of the capability map.
 */
export function isGenericMapping(z2mProperty: string, expose: zigbeeHerdsmanConverter.Expose): boolean {
  return !manualEntryApplies(z2mProperty, expose);
}

/*------------------------------------------------------------------------*/
/* Helper functions
/*------------------------------------------------------------------------*/

function getDeviceModel(device: Z2MDevice): string {
  // Look in definition.model
  if (device.definition?.model) {
    return device.definition.model.trim().toUpperCase();
  }
  // Try model_id
  if (device.model_id) {
    return device.model_id.trim().toUpperCase();
  }
  return '';
}

// Homey capabilities with a fixed unit. A Z2M value in another unit is converted to it.
interface StandardUnit {
  unit: string;
  scales: { [unit: string]: number };
}

const standardUnits: { [capability: string]: StandardUnit } = {
  meter_power: { unit: 'kWh', scales: { Wh: 0.001, kWh: 1, MWh: 1000 } },
  measure_power: {
    unit: 'W',
    scales: {
      mW: 0.001, mWt: 0.001, W: 1, kW: 1000,
    },
  },
  measure_current: { unit: 'A', scales: { mA: 0.001, A: 1 } },
  measure_voltage: {
    unit: 'V',
    scales: {
      mV: 0.001, V: 1, volt: 1, Volt: 1, kV: 1000,
    },
  },
  measure_apparent_power: { unit: 'VA', scales: { VA: 1, kVA: 1000 } },
  measure_pressure: {
    unit: 'mbar',
    scales: {
      Pa: 0.01, hPa: 1, mbar: 1, kPa: 10, bar: 1000, psi: 68.9476,
    },
  },
  measure_distance: {
    unit: 'm',
    scales: {
      mm: 0.001, cm: 0.01, m: 1, km: 1000,
    },
  },
  measure_temperature: { unit: '°C', scales: { '°C': 1, '℃': 1 } },
  measure_reactive_power: {
    unit: 'var',
    scales: {
      var: 1, VAR: 1, VAr: 1, kvar: 1000, kVAr: 1000,
    },
  },
  meter_reactive_energy: {
    unit: 'kvarh',
    scales: {
      varh: 0.001, VArh: 0.001, kvarh: 1, kVArh: 1,
    },
  },
  measure_water: { unit: 'L/min', scales: { 'L/min': 1, 'L/h': 1 / 60, 'm³/h': 1000 / 60 } },
  meter_water: { unit: 'm³', scales: { L: 0.001, 'm³': 1 } },
  measure_ch2o: { unit: 'μg/m³', scales: { 'µg/m³': 1, 'μg/m³': 1, 'mg/m³': 1000 } },
  measure_tvoc: { unit: 'μg/m³', scales: { 'µg/m³': 1, 'μg/m³': 1, 'mg/m³': 1000 } },
};

// °F is the one unit that needs an offset as well
const fahrenheit = (v: number) => ((v - 32) * 5) / 9;

/**
 * The Homey unit of a capability with a fixed unit, and the conversion from the Z2M unit to it.
 * Undefined when the capability has no fixed unit or the Z2M unit is unknown.
 */
export function standardUnit(capability: string, z2mUnit?: string): { unit: string, convert: (v: number) => number } | undefined {
  const standard = standardUnits[capability.split('.')[0]];
  if (!standard || !z2mUnit) return undefined;
  if (standard.unit === '°C' && z2mUnit === '°F') return { unit: '°C', convert: fahrenheit };
  const scale = standard.scales[z2mUnit];
  if (scale === undefined) return undefined;
  // toPrecision drops the float noise of the conversion, e.g. 1234 Wh to 1.234 kWh
  return { unit: standard.unit, convert: (v) => (scale === 1 ? v : Number((v * scale).toPrecision(12))) };
}

function resolveCapabilityEntry(
  entry: CapabilityMapEntry,
  expose: zigbeeHerdsmanConverter.Expose,
): CapabilityMap | null {
  const tuple = typeof entry === 'function' ? entry(expose) : entry;

  if (!tuple) return null;

  if (Array.isArray(tuple)) {
    // Normalize single-cap tuple to multi-cap format
    const [cap, z2mToHomey, homeyToZ2m] = tuple as SingleCapabilityMap;
    const convert = standardUnit(cap, (expose as zigbeeHerdsmanConverter.Numeric).unit)?.convert;
    return {
      caps: [cap],
      z2mToHomey: (z2mVal, z2mState, device) => {
        const result = z2mToHomey(z2mVal, z2mState, device);
        if (result === null) return null;
        if (convert && typeof result === 'number') return { [cap]: convert(result) };
        return { [cap]: result };
      },
      homeyToZ2m: homeyToZ2m ? (vals, getCapValue) => homeyToZ2m(vals[cap], getCapValue) : undefined,
    };
  }
  return tuple;
}

export function getCapabilityConverters(z2mProperty: string, expose: zigbeeHerdsmanConverter.Expose): CapabilityConverters | null {
  const entry = findCapabilityEntry(z2mProperty, expose);
  if (!entry) return null;

  const resolved = resolveCapabilityEntry(entry, expose);
  if (!resolved) return null;

  const { caps: homeyCapabilities, z2mToHomey, homeyToZ2m } = resolved;

  return {
    z2mToHomey,
    homeyToZ2m: homeyToZ2m
      ? (changedValues: Record<string, any>, getCapValue: (cap: string) => any) => {
        // Merge current values with changed values for capabilities in this group
        const mergedValues: Record<string, any> = {};
        for (const cap of homeyCapabilities) {
          mergedValues[cap] = changedValues[cap] ?? getCapValue(cap);
        }
        return homeyToZ2m(mergedValues, getCapValue);
      }
      : undefined,
  };
}

// The expose fields the app acts on: the capability mapping itself (name, type, features), the
// command handling (access, values) and the capability options (unit, name). Everything else that
// Z2M puts in an expose (description, label, value_min/max/step, category, ...) can change in a
// Zigbee2MQTT release without any effect here, so it must not trigger a capability migration.
function significantExpose(expose: zigbeeHerdsmanConverter.Expose) {
  const exp = expose as any;
  return {
    name: exp.name,
    property: exp.property,
    type: exp.type,
    access: exp.access,
    unit: exp.unit,
    values: exp.values,
    value_on: exp.value_on,
    value_off: exp.value_off,
    features: exp.features?.map((feature: any) => feature.name),
  };
}

/**
 * Stable signature of everything the app derives from the Z2M exposes: the Homey capabilities plus
 * the expose fields listed above. Two mappings with the same signature behave identically, so a
 * Zigbee2MQTT upgrade only needs a migration when the signature changes.
 */
export function capabilityMappingsSignature(mappings: CapabilityMappings): string {
  const significant = Object.keys(mappings).sort().map((property) => ({
    property,
    caps: mappings[property].homeyCapabilities,
    expose: significantExpose(mappings[property].expose),
  }));
  return JSON.stringify(significant);
}

/**
 * Whether the device definition exposes the property, also as a feature.
 */
export function isExposed(device: Z2MDevice, z2mProperty: string): boolean {
  const has = (expose: zigbeeHerdsmanConverter.Expose): boolean => expose.property === z2mProperty
    || !!expose.features?.some(has);
  return !!device.definition?.exposes?.some(has);
}

// Enum capabilities whose picker gets the device's own values. Their mapping passes the value as is.
const deviceValueCapabilities = [
  'preset', 'system_mode', 'fan_mode', 'effect', 'sensitivity', 'sensor', 'pilot_wire_mode', 'mode', 'programming_operation_mode',
];

export interface EnumValue {
  id: string;
  title: Record<string, string>;
}

/**
 * The device's own values for an enum capability's picker, titled from the manifest where it has the
 * value. Undefined when the capability keeps its manifest values.
 */
export function deviceEnumValues(
  capability: string,
  expose: zigbeeHerdsmanConverter.Expose,
  manifestValues: EnumValue[] = [],
): EnumValue[] | undefined {
  const values = (expose as any).values as unknown[];
  if (expose.type !== 'enum' || !Array.isArray(values) || values.length === 0) return undefined;
  if (!deviceValueCapabilities.includes(capability.split('.')[0])) return undefined;
  return values.map((value) => {
    const id = String(value);
    const title = manifestValues.find((v) => v.id === id)?.title
      ?? { en: id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) };
    return { id, title };
  });
}

export function isPropertySupported(z2mProperty: string): boolean {
  return z2mProperty in capabilityMap;
}

export interface MapCapabilitiesOptions {
  /** Whether this is a group (skips linkquality capability) */
  isGroup?: boolean;
  /** Properties discovered from status reports that are missing from Z2M exposes */
  discoveredProperties?: string[];
}

export function mapCapabilities(device: Z2MDevice, options: MapCapabilitiesOptions = {}): CapabilityMappings {
  const mappings: CapabilityMappings = {};
  const definedHomeyCapabilities = new Set<string>();
  const { isGroup = false, discoveredProperties = [] } = options;

  // Get the device model for skip/add map lookups
  const modelId = getDeviceModel(device);

  // Get the array of capabilities to skip for this model
  const skipCapabilities = propertySkipMap[modelId] || [];

  // Get additional exposes to add for this model
  const addProperties = propertyAddMap[modelId] || [];

  const addCapability = (expose: zigbeeHerdsmanConverter.Expose, parentType?: string) => {
    if (!expose.property) return;

    // Handle windowcoverings_set/position: remove onoff capability if present
    if (expose.property === 'windowcoverings_set' || expose.property === 'position') {
      if (mappings.state && mappings.state.homeyCapabilities.includes('onoff')) {
        definedHomeyCapabilities.delete('onoff');
        delete mappings.state;
      }
    }

    if ((expose as any).category === 'config' && !configAllowList.includes(expose.property)) return;
    // A feature of a composite or list is sent inside its parent, which a capability cannot do
    if (parentType === 'composite' || parentType === 'list') return;

    const entry = findCapabilityEntry(expose.property, expose, parentType);
    if (!entry) return;

    const resolved = resolveCapabilityEntry(entry, expose);
    if (!resolved) return;

    const { caps: homeyCapabilities } = resolved;

    // Filter out already defined, skipped, or group-excluded capabilities
    const capsToAdd = homeyCapabilities.filter((cap) => {
      if (definedHomeyCapabilities.has(cap)) return false;
      if (skipCapabilities.includes(cap)) return false;
      if (isGroup && cap === 'measure_linkquality') return false;
      return true;
    });

    if (capsToAdd.length === 0) return;

    // Mark capabilities as defined
    capsToAdd.forEach((cap) => definedHomeyCapabilities.add(cap));

    mappings[expose.property] = {
      homeyCapabilities: capsToAdd,
      expose,
    };
  };

  // Collect all exposes from device definition
  let exposes: zigbeeHerdsmanConverter.Expose[] = [];
  if (device.definition?.exposes) {
    exposes = [...device.definition.exposes];
  }

  // Add model-specific additional properties
  exposes = exposes.concat(addProperties);

  // Add global properties that are not in the device definition but are provided by Z2M
  if (!isGroup) {
    if (!exposes.find((e) => e.property === 'last_seen')) {
      exposes.push({
        type: 'text',
        name: 'last_seen',
        property: 'last_seen',
        access: 1,
      } as any);
    }
    if (!exposes.find((e) => e.property === 'linkquality')) {
      exposes.push({
        type: 'numeric',
        name: 'linkquality',
        property: 'linkquality',
        access: 1,
      } as any);
    }
  }

  // Add dynamically discovered properties missing from Z2M exposes. A group reports the state of
  // what it can be commanded to do, e.g. state when its member only exposes state_1, so it is settable.
  for (const prop of discoveredProperties) {
    if (!exposes.find((e) => e.property === prop)) {
      exposes.push({
        name: prop,
        property: prop,
        access: isGroup ? 7 : 1,
      } as any);
    }
  }

  // Process all exposes. Those of an endpoint come last: when a device has both a main light and
  // an endpoint light that map to the same capability, such as state and state_white, the main
  // light keeps it
  const withEndpoint = (expose: zigbeeHerdsmanConverter.Expose) => ((expose as any).endpoint ? 1 : 0);
  exposes.sort((a, b) => withEndpoint(a) - withEndpoint(b));
  exposes.forEach((expose) => {
    // Process nested features first (e.g., for composite capabilities like light)
    expose.features?.forEach((feature) => addCapability(feature, expose.type));
    addCapability(expose);
  });

  return mappings;
}

// Homey class and icon of a device. The exposes say what a device does, so they decide; the
// description is free text and only refines the result. In every list the first hit wins.
type ClassIcon = [string, string];

// Description keywords that refine the class the exposes gave
const descriptionRefinements: { [homeyClass: string]: [string, ClassIcon][] } = {
  windowcoverings: [
    ['garage', ['garagedoor', 'garage_door.svg']],
    ['curtain', ['curtain', 'curtains.svg']],
    ['awning', ['sunshade', 'sunshade.svg']],
    ['sunshade', ['sunshade', 'sunshade.svg']],
    ['shutter', ['shutterblinds', 'blinds.svg']],
    ['blind', ['blinds', 'blinds.svg']],
    ['roller', ['blinds', 'blinds.svg']],
    ['shade', ['blinds', 'blinds.svg']],
  ],
  thermostat: [
    ['valve', ['thermostat', 'radiator_valve.svg']],
    ['trv', ['thermostat', 'radiator_valve.svg']],
    ['thermostat', ['thermostat', 'thermostat.svg']],
    ['heater', ['heater', 'heater.svg']],
    ['radiator', ['heater', 'heater.svg']],
    ['pilot wire', ['heater', 'heater.svg']],
  ],
  fan: [
    ['purifier', ['airpurifier', 'fan.svg']],
  ],
  light: [
    ['2 channel dimmer', ['light', '2gangdimmer.svg']],
    ['strip', ['light', 'led_strip.svg']],
  ],
  socket: [
    ['siren', ['siren', 'siren.svg']],
    ['garage', ['garagedoor', 'garage_door.svg']],
    ['gas', ['other', 'icon.svg']],
    ['valve', ['watervalve', 'water_valve.svg']],
    ['pilot wire', ['heater', 'heater.svg']],
    ['heater', ['heater', 'heater.svg']],
    ['radiator', ['heater', 'heater.svg']],
    ['thermostat', ['thermostat', 'thermostat.svg']],
    ['power strip', ['socket', 'power_strip.svg']],
    ['plug', ['socket', 'socket.svg']],
    ['outlet', ['socket', 'socket.svg']],
    ['socket', ['socket', 'socket.svg']],
    ['2 gang', ['socket', '2gangswitch.svg']],
  ],
  sensor: [
    ['pilot wire', ['heater', 'heater.svg']],
    ['keypad', ['button', 'wireless_switch.svg']],
  ],
  remote: [
    ['vibration', ['sensor', 'vibration_sensor.svg']],
    ['doorbell', ['doorbell', 'doorbell.svg']],
    ['remote', ['remote', 'remote_control.svg']],
  ],
};

// Description keywords for a device whose exposes say nothing about what it is
const descriptionFallback: [string, ClassIcon][] = [
  ['smoke', ['smokealarm', 'smoke_detector.svg']],
  ['contact', ['sensor', 'contact.svg']],
  ['door sensor', ['sensor', 'contact.svg']],
  ['motion', ['sensor', 'motion.svg']],
];

// Default icon per class the exposes give
const classIcons: { [homeyClass: string]: string } = {
  lock: 'lock.svg',
  thermostat: 'thermostat.svg',
  windowcoverings: 'window_coverings.svg',
  fan: 'fan.svg',
  smokealarm: 'smoke_detector.svg',
  siren: 'siren.svg',
  light: 'light.svg',
  socket: 'switch_module.svg',
  remote: 'wireless_switch.svg',
};

// Exposed properties that make a device without anything to control a sensor, with their icon.
// Detections come before the action of a button, measurements after it: a button can also measure
// the temperature.
const detectionProperties: [string, string][] = [
  ['water_leak', 'water_leak.svg'],
  ['contact', 'contact.svg'],
  ['occupancy', 'motion.svg'],
  ['presence', 'motion.svg'],
  ['vibration', 'vibration_sensor.svg'],
  ['soil_moisture', 'soil_sensor.svg'],
  ['wind_speed', 'weather_station.svg'],
  ['co2', 'air_quality.svg'],
  ['voc', 'air_quality.svg'],
  ['pm25', 'air_quality.svg'],
  ['formaldehyd', 'air_quality.svg'],
];
const measurementProperties: [string, string][] = [
  ['temperature', 'temperature_sensor.svg'],
  ['humidity', 'temperature_sensor.svg'],
  ['illuminance', 'light_sensor.svg'],
  ['energy', 'energy_meter.svg'],
  ['power', 'energy_meter.svg'],
];

// Measurements a light itself can report. Any other measurement, such as CO2 or PM2.5, makes a
// device with a light expose a sensor with a status light, not a light.
const LIGHT_MEASUREMENTS = ['measure_power', 'measure_voltage', 'measure_current', 'measure_linkquality', 'measure_battery', 'measure_temperature.device'];

function measuresSomething(device: Z2MDevice) {
  return Object.values(mapCapabilities(device)).some((mapping) => mapping.homeyCapabilities
    .some((cap) => cap.startsWith('measure_') && !LIGHT_MEASUREMENTS.includes(cap)));
}

// The class from the exposes alone: what the device can be controlled as, else what it senses
function classFromExposes(device: Z2MDevice): ClassIcon | null {
  const exposes = device.definition?.exposes || [];
  const types = new Set(exposes.map((expose) => expose.type));
  const properties = new Set<string>();
  exposes.forEach((expose) => {
    if (expose.property) properties.add(expose.property);
    expose.features?.forEach((feature) => {
      if (feature.property) properties.add(feature.property);
    });
  });
  const withIcon = (homeyClass: string): ClassIcon => [homeyClass, classIcons[homeyClass]];

  if (types.has('lock') || properties.has('lock_state')) return withIcon('lock');
  if (types.has('climate')) return withIcon('thermostat');
  if (types.has('cover')) return withIcon('windowcoverings');
  if (types.has('fan')) return withIcon('fan');
  if (['smoke', 'smoke_state', 'smoke_sensor_state', 'smoke_alarm_1'].some((property) => properties.has(property))) return withIcon('smokealarm');
  if (properties.has('warning')) return withIcon('siren');
  if (types.has('light') && !measuresSomething(device)) return withIcon('light');
  if (types.has('switch')) return withIcon('socket');
  const detection = detectionProperties.find(([property]) => properties.has(property));
  if (detection) return ['sensor', detection[1]];
  if (properties.has('action')) return withIcon('remote');
  const measurement = measurementProperties.find(([property]) => properties.has(property));
  if (measurement) return ['sensor', measurement[1]];
  return null;
}

export function mapClassAndIcon(device: Z2MDevice): { homeyClass: string, icon: string } {
  const description = (device.definition?.description || '').toLowerCase();
  if (/range extender|repeater/.test(description)) return { homeyClass: 'other', icon: 'range_extender.svg' };

  const fromExposes = classFromExposes(device);
  if (!fromExposes) {
    const fallback = descriptionFallback.find(([keyword]) => description.includes(keyword));
    const [homeyClass, icon] = fallback ? fallback[1] : ['other', 'icon.svg'];
    return { homeyClass, icon };
  }

  const refinement = (descriptionRefinements[fromExposes[0]] || [])
    .find(([keyword]) => description.includes(keyword));
  const [homeyClass, icon] = refinement ? refinement[1] : fromExposes;
  // A remote that is not described as one is a set of buttons
  if (homeyClass === 'remote' && !refinement) return { homeyClass: 'button', icon };
  return { homeyClass, icon };
}

/*
https://www.zigbee2mqtt.io/supported-devices/
*/
