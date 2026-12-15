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

const toNumber = (v: unknown) => Number(v);
const asIs = (v: unknown) => v;
const asText = (v: unknown) => (v || '').toString();
const propertyOf = (expose: zigbeeHerdsmanConverter.Expose) => expose.property as string;

// Builders for the common entries. A settable entry sends its value back under the property it maps.
const num = (capability: string): SingleCapabilityMap => [capability, toNumber];
const settableNum = (capability: string): CapabilityMapEntry => (expose) => [capability, toNumber,
  (v) => ({ [propertyOf(expose)]: Number(v) })];
const brightness = (capability: string): CapabilityMapEntry => (expose) => [capability, (v) => Number(v) / 254,
  (v) => ({ [propertyOf(expose)]: Number(v) * 254 })];
const colorTemp = (capability: string): CapabilityMapEntry => (expose) => [capability, (v) => (Number(v) - 153) / 347,
  (v) => ({ [propertyOf(expose)]: 153 + Number(v) * 347 })];
// A switch with the fixed values ON and OFF
const onOff = (capability: string): CapabilityMapEntry => (expose) => [capability, (v) => v === 'ON',
  (v) => ({ [propertyOf(expose)]: v ? 'ON' : 'OFF' })];
const lock = (capability: string): CapabilityMapEntry => (expose) => [capability, (v) => v === 'LOCK',
  (v) => ({ [propertyOf(expose)]: v ? 'LOCK' : 'UNLOCK' })];
const settableEnum = (capability: string) => (expose: zigbeeHerdsmanConverter.Expose): SingleCapabilityMap => [capability, asIs,
  (v) => ({ [propertyOf(expose)]: v })];
// A read only value passed as is
const plain = (capability: string): SingleCapabilityMap => [capability, asIs];
const text = (capability: string): SingleCapabilityMap => [capability, asText];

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

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

// Entries for each id of a series, e.g. temperature_1 to temperature_8
function series(ids: string[], entries: (id: string) => [string, CapabilityMapEntry][]): { [key: string]: CapabilityMapEntry } {
  return Object.fromEntries(ids.flatMap(entries));
}

const lastSeen = (v: any, _state: unknown, device: any) => {
  if (!v) return '';
  const date = new Date(typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);
  if (Number.isNaN(date.getTime())) return v.toString();
  const format = (timeZone: string) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(date);
    const part = (type: string) => parts.find((p) => p.type === type)?.value || '00';
    return `${part('day')}-${part('month')} ${part('hour')}:${part('minute')}`;
  };
  try {
    return format(device?.homey?.clock?.getTimezone() || 'UTC');
  } catch {
    return format('UTC'); // unknown time zone
  }
};

const capabilityMap: { [key: string]: CapabilityMapEntry } = {
  // Standard Homey Number capabilities
  current_heating_setpoint: settableNum('target_temperature'),
  temperature: num('measure_temperature'),
  occupied_heating_setpoint: settableNum('target_temperature.local'),
  local_temperature: num('measure_temperature.local'),
  frost_protection_temperature: settableNum('target_temperature.frost_protection'),
  device_temperature: num('measure_temperature.device'),
  internalTemperature: num('measure_temperature.internal'),
  external_temperature: settableNum('measure_temperature.external'),
  co: num('measure_co'),
  carbon_monoxide_value: num('measure_co'), // e.g. Nous E12
  co2: num('measure_co2'),
  smoke_concentration: num('measure_pm1'),
  pm10: num('measure_pm10'),
  pm25: num('measure_pm25'),
  humidity: num('measure_humidity'),
  external_humidity: settableNum('measure_humidity.external'),
  soil_moisture: num('measure_humidity.soil'),
  pressure: num('measure_pressure'),
  battery: num('measure_battery'),
  power: num('measure_power'),
  voltage: (exp) => [(exp as zigbeeHerdsmanConverter.Numeric)?.unit === 'V' ? 'measure_voltage' : 'measure_voltage_mv', toNumber],
  current: num('measure_current'),
  illuminance: num('measure_luminance'),
  illuminance_lux: num('measure_luminance.lux'),
  water_flow: num('measure_water'),
  energy: num('meter_power'),
  water_consumed: num('meter_water'),
  position: ['windowcoverings_set', (v) => Number(v) / 100, (v) => ({ position: Number(v) * 100 })],
  tilt: ['windowcoverings_tilt_set', (v) => Number(v) / 100, (v) => ({ tilt: Number(v) * 100 })],
  valve_state: ['valve_state', toNumber, (v) => ({ valve_state: Number(v) * 100 })],
  target_distance: num('target_distance'),
  wind_speed: num('measure_wind_strength'),
  wind_direction: num('measure_wind_angle'),
  gust_speed: num('measure_gust_strength'),
  uv_index: num('measure_ultraviolet'),
  precipitation: num('measure_rain'),
  rain_rate: num('measure_rain_intensity'),
  ac_frequency: num('measure_frequency'),
  produced_energy: num('meter_power.exported'),
  current_temperature: num('measure_temperature'), // air conditioner adapters
  outdoor_temperature: num('measure_temperature.outdoor'),
  pi_heating_demand: num('measure_heating_demand'),
  unoccupied_heating_setpoint: settableNum('target_temperature.unoccupied'),
  occupied_cooling_setpoint: settableNum('target_temperature.cooling'),
  ...series(range(1, 8), (i) => [[`temperature_${i}`, num(`measure_temperature.${i}`)]]),
  ...series(['a', 'b', 'c'], (phase) => ['power', 'current', 'voltage'].flatMap((quantity): [string, CapabilityMapEntry][] => [
    [`${quantity}_${phase}`, num(`measure_${quantity}.${phase}`)],
    [`${quantity}_phase_${phase}`, num(`measure_${quantity}.${phase}`)],
  ])),

  // Color light related number capabilities
  brightness: brightness('dim'),
  brightness_11: brightness('dim.11'),
  brightness_l1: brightness('dim.l1'),
  brightness_l2: brightness('dim.l2'),
  color_temp: colorTemp('light_temperature'),
  // Main panel of lights with a separate white and color light, such as the Aqara T1M ceiling light
  brightness_white: brightness('dim'),
  color_temp_white: colorTemp('light_temperature'),
  color_temp_11: colorTemp('light_temperature.11'),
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
  voc: num('measure_tvoc'),
  voc_index: num('measure_tvoc_index'),
  aqi: num('measure_aqi'),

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
  state_white: onOff('onoff'),
  ...series(['11', 'l1', 'l2', 'l3', 'l4', 'left', 'center', 'right', 'top', 'bottom', 'center_left', 'center_right'],
    (channel) => [[`state_${channel}`, onOff(`onoff.${channel}`)]]),
  ...series(['l5', 'l6', 'l7', 'l8', 'l9', ...range(1, 8)], (channel) => [[`state_${channel}`, binaryEntry(`onoff.${channel}`)]]),
  eco_mode: binaryEntry('onoff.eco'),
  window_open: binaryEntry('alarm_generic.open_window', false),
  backlight_mode: onOff('onoff.backlight'),
  indicator: onOff('onoff.indicator'), // TuYa ZG-204ZM presence sensor
  heartbeat: onOff('onoff.heartbeat'), // Bosch TwinGuard
  pre_alarm: onOff('onoff.pre_alarm'), // Bosch TwinGuard
  self_test: onOff('onoff.self_test'), // Bosch TwinGuard
  open_window: ['alarm_generic.open_window', (v) => v === 'ON'],
  identify: ['button.identify', (v) => v === 'NEVER_PUBLISHED', () => ({ identify: 'identify' })],
  thermostat_mode: onOff('onoff.thermostat_mode'),

  device_fault: plain('alarm_problem'),
  vibration: plain('alarm_vibration'),
  gas: plain('alarm_gas'),
  occupancy: plain('alarm_occupancy'),
  ...series(range(1, 4), (i) => [[`mmwave_area${i}_occupancy`, plain(`alarm_occupancy.area${i}`)]]),
  presence: plain('alarm_presence'),
  pir_detection: plain('alarm_motion'),
  contact: ['alarm_contact', (v) => !v],
  carbon_monoxide: plain('alarm_co'),
  tamper: plain('alarm_tamper'),
  smoke: plain('alarm_smoke'),
  water_leak: plain('alarm_water'),
  rain: plain('alarm_water.rain'),
  rain_status: plain('alarm_rain'),
  water_warning: ['alarm_water.warning', (v) => v === 'alarm'],
  battery_low: plain('alarm_battery'),
  lock: ['locked', asIs, (v) => ({ lock: v ? 'LOCK' : 'UNLOCK' })],
  child_lock: lock('locked.child'),
  hooks_lock: lock('locked.hooks'),
  hand_open: ['locked.hand_open', (v) => v === 'OFF', (v) => ({ hand_open: v ? 'OFF' : 'ON' })], // Aqara Curtain driver E1
  garage_door_contact: plain('garagedoor_closed'),

  // Custom number capabilities
  linkquality: num('measure_linkquality'),
  strength: num('meter_strength'),
  ...series(['x', 'y', 'z'], (axis) => [[`angle_${axis}`, num(`meter_angle_${axis}`)], [`${axis}_axis`, num(`meter_axis_${axis}`)]]),
  action_group: num('action_group'),
  action_level: num('action_level'),
  // Raw Z2M value; scale differs per fromZigbee converter (transtime or transtime/100), so no fixed unit here
  action_transition_time: num('action_transition_time'),

  // Custom string capabilities
  action: text('action'),
  last_seen: ['last_seen', lastSeen],
  running_state: text('running_state'),
  motion_state: text('motion_state'),
  siren_state: text('siren_state'),
  weather_condition: text('weather_condition'),

  // Custom settable ENUM capabilities
  battery_state: plain('battery_state'),
  preset: settableEnum('preset'), // ["auto", "manual", "holiday"]
  power_on_behavior: settableEnum('power_on_behavior'), // [off, on, toggle, previous]
  power_on_behavior_11: settableEnum('power_on_behavior.11'),
  color_power_on_behavior: settableEnum('color_power_on_behavior'), // [initial, previous, cutomized]
  power_outage_memory: settableEnum('power_outage_memory'), // [off, on, restore]
  indicator_mode: settableEnum('indicator_mode'), // [off, off/on, on/off, on]
  switch_type: settableEnum('switch_type'), // [toggle, state, momentary]
  ...series(['l1', 'l2', 'left', 'center', 'right', 'top', 'bottom', 'center_left', 'center_right'],
    (channel) => [[`switch_type_${channel}`, settableEnum(`switch_type.${channel}`)]]),
  system_mode: settableEnum('system_mode'), // thermostats
  fan_mode: settableEnum('fan_mode'),
  sensor: settableEnum('sensor'), // ["IN", "AL", "OU"]  // thermostats and mmWave presence
  effect: settableEnum('effect'), // [blink, breathe, okay, channel_change, finish_effect, stop_effect]
  effect_11: settableEnum('effect.11'),
  alarm: settableEnum('alarm_sound'), // [stop, pre_alarm, fire, burglar]
  sensitivity: settableEnum('sensitivity'), // [low, medium, high]
  motion_sensitivity: settableEnum('sensitivity.motion'),
  pilot_wire_mode: settableEnum('pilot_wire_mode'), // [comfort, eco, frost_protection, off, comfort_-1, comfort_-2]
  // a read only one falls back to the generic status
  mode: (expose) => (expose.access & 2 ? settableEnum('mode')(expose) : null), // e.g. airco [heat, cool, auto, dry, fan_only]
  programming_operation_mode: (expose) => (expose.access & 2 ? settableEnum('programming_operation_mode')(expose) : null), // [setpoint, schedule, eco]
  // Energy meters such as the LiXee ZLinky (#81)
  current_summ_delivered: num('meter_power'),
  current_summ_received: num('meter_power.exported'),
  ...series(range(1, 10), (i) => [[`current_tier${i}_summ_delivered`, num(`meter_power.tier${i}`)]]),
  active_power: num('measure_power'),
  rms_voltage: num('measure_voltage'),
  rms_current: num('measure_current'),
  apparent_power: num('measure_apparent_power'),
  ...series(['b', 'c'], (phase) => [
    [`active_power_ph_${phase}`, num(`measure_power.${phase}`)],
    [`rms_voltage_ph_${phase}`, num(`measure_voltage.${phase}`)],
    [`rms_current_ph_${phase}`, num(`measure_current.${phase}`)],
    [`apparent_power_ph_${phase}`, num(`measure_apparent_power.${phase}`)],
  ]),
  total_apparent_power: num('measure_apparent_power.total'),
  power_factor: num('measure_power_factor'),
  ...series(range(1, 3), (i) => [
    [`power_l${i}`, num(`measure_power.l${i}`)],
    [`energy_l${i}`, num(`meter_power.l${i}`)],
    [`voltage_l${i}`, num(`measure_voltage.l${i}`)],
    [`current_l${i}`, num(`measure_current.l${i}`)],
  ]),
  ...series(range(1, 15), (i) => [
    [`temperature_l${i}`, num(`measure_temperature.l${i}`)],
    [`local_temperature_l${i}`, num(`measure_temperature.l${i}`)],
  ]),
  ...series(range(0, 15), (i) => [[`humidity_${i}`, num(`measure_humidity.${i}`)]]),
  ...series(range(1, 6), (i) => [[`humidity_l${i}`, num(`measure_humidity.l${i}`)]]),
  illuminance_2: num('measure_luminance.2'),
  illuminance_3: num('measure_luminance.3'),
  illuminance_l1: num('measure_luminance.l1'),
  pressure_1: num('measure_pressure.1'),
  pressure_2: num('measure_pressure.2'),
  pressure_l1: num('measure_pressure.l1'),
  ...series(range(1, 10), (i) => [[`occupancy_${i}`, binaryEntry(`alarm_occupancy.area${i}`, false)]]),
  dew_point: num('measure_temperature.dew_point'),
  pm1: num('measure_pm1'),
  noise: (exp) => (exp.type === 'numeric' ? num('measure_noise') : null),
  // Homey's air quality capabilities are in µg/m³, the unit shown follows Z2M
  formaldehyde: num('measure_ch2o'),
  ozone: num('measure_o3'),
  nox_index: num('measure_nox'),
  vpd: num('measure_vpd'),
};

// Z2M marks settings with category 'config'. Those are set in the Zigbee2MQTT frontend and get no
// capability, except the properties listed here.
const configAllowList: string[] = [
  'child_lock', // useful in flows
  'state', // some devices mark their main switch as a setting, e.g. the _TZE204_3regm3h6 heater
  'effect', // Aqara T1M RGB effect (#95)
  'external_temperature', // Aqara W100: set from a flow with another sensor's value
  'external_humidity', // Aqara W100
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

// A Z2M name as a title, e.g. 'power_on_behavior' to 'Power on behavior'
export const humanize = (name: string) => name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

const capabilitySuffix = (property: string) => property.toLowerCase().replace(/[^a-z0-9_]/g, '_');

// Collects an item per property from all exposes and their features, the features first. Features
// of a composite or list are skipped: they are sent inside their parent.
function collectFromExposes<T extends { property: string }>(
  device: Z2MDevice,
  make: (expose: zigbeeHerdsmanConverter.Expose, parentType?: string) => T | null,
): T[] {
  const items: T[] = [];
  const visit = (expose: zigbeeHerdsmanConverter.Expose, parentType?: string) => {
    if (expose.type !== 'composite' && expose.type !== 'list') {
      expose.features?.forEach((feature) => visit(feature, expose.type));
    }
    if (items.some((item) => item.property === expose.property)) return;
    const item = make(expose, parentType);
    if (item) items.push(item);
  };
  device.definition?.exposes?.forEach((expose) => visit(expose));
  return items;
}

// The name of a value in the flow cards, with its channel: the name is the same on every channel
function flowLabel(expose: any): string {
  return [expose.label || humanize(expose.name), expose.endpoint ? String(expose.endpoint).toUpperCase() : ''].join(' ').trim();
}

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
  return collectFromExposes(device, (expose, parentType) => {
    if (!isFlowEnum(expose, parentType)) return null;
    const exp = expose as any;
    return {
      property: exp.property,
      label: flowLabel(exp),
      values: exp.values,
      readable: (exp.access & 1) === 1,
      settable: (exp.access & 2) === 2,
    };
  });
}

// Readable enums without a manual mapping. 'off' plus one other value is a switch; any other
// settable enum is nearly always a setting, so it only gets the flow cards. The rest is shown as text.
function genericEnumEntry(expose: zigbeeHerdsmanConverter.Expose, parentType?: string): CapabilityMapEntry | null {
  if (!isFlowEnum(expose, parentType) || !(expose.access & 1)) return null;
  const { property, values } = expose as zigbeeHerdsmanConverter.Enum & { property: string };
  const suffix = capabilitySuffix(property);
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

// Values that are no use in a capability or a flow card, so the generic mapping skips them
const genericSkipList: RegExp[] = [
  /^schedule_/, // the weekly schedule of a thermostat, one text per day, e.g. the TV02
  /^pmtsd_from_w100_data$/, // raw data of the Aqara W100
];

// A value the generic mapping and flow cards can use: no setting or diagnostic (Z2M category), not
// the action of a button (it has its own cards) and not inside a composite, so its value is a top
// level property of the state
function isFlowValue(expose: zigbeeHerdsmanConverter.Expose, parentType?: string): boolean {
  const exp = expose as any;
  return ['numeric', 'binary', 'text'].includes(exp.type) && !!exp.property && !exp.category
    && exp.property !== 'action' && parentType !== 'composite' && parentType !== 'list'
    && !genericSkipList.some((pattern) => pattern.test(exp.property.toLowerCase()));
}

// Read only values without a manual mapping. A setting is settable, so it only gets the flow cards.
function genericValueEntry(expose: zigbeeHerdsmanConverter.Expose, parentType?: string): CapabilityMapEntry | null {
  if (!isFlowValue(expose, parentType) || !(expose.access & 1) || (expose.access & 2)) return null;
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
  return collectFromExposes(device, (expose, parentType) => {
    if (!isFlowValue(expose, parentType)) return null;
    const exp = expose as any;
    return {
      property: exp.property,
      label: flowLabel(exp),
      type: exp.type,
      unit: exp.unit,
      min: exp.value_min,
      max: exp.value_max,
      valueOn: exp.value_on,
      valueOff: exp.value_off,
      readable: (exp.access & 1) === 1,
      settable: (exp.access & 2) === 2,
    };
  });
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
  return (device.definition?.model || device.model_id || '').trim().toUpperCase();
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
    // Z2M reports an unknown value as null: it leaves the capability as is, not 0 or false
    z2mToHomey: (z2mVal, z2mState, device) => (z2mVal === null || z2mVal === undefined
      ? null : z2mToHomey(z2mVal, z2mState, device)),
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
// command handling (access, values) and the capability options (unit, name, endpoint, range).
// Everything else that Z2M puts in an expose (description, label, category, ...) can change in a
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
    value_min: exp.value_min,
    value_max: exp.value_max,
    value_step: exp.value_step,
    endpoint: exp.endpoint,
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

export interface EnumValue {
  id: string;
  title: Record<string, string>;
}

/**
 * The device's own values for an enum capability's picker, titled from the manifest where it has the
 * value. Only for a mapping that passes the value as is both ways, since Homey refuses a value not
 * in the list. Undefined when the capability keeps its manifest values.
 */
export function deviceEnumValues(
  capability: string,
  expose: zigbeeHerdsmanConverter.Expose,
  manifestValues: EnumValue[] = [],
): EnumValue[] | undefined {
  const values = (expose as any).values as unknown[];
  if (expose.type !== 'enum' || !Array.isArray(values) || values.length === 0) return undefined;
  const converters = expose.property ? getCapabilityConverters(expose.property, expose) : null;
  const passesAsIs = values.every((value) => typeof value === 'string'
    && converters?.z2mToHomey(value, {})?.[capability] === value
    && (!converters.homeyToZ2m || converters.homeyToZ2m({ [capability]: value }, () => undefined)?.[expose.property] === value));
  if (!passesAsIs) return undefined;
  return values.map((value) => {
    const id = String(value);
    const title = manifestValues.find((v) => v.id === id)?.title ?? { en: humanize(id) };
    return { id, title };
  });
}

export function isPropertySupported(z2mProperty: string): boolean {
  return z2mProperty in capabilityMap;
}

export function supportedProperties(): string[] {
  return Object.keys(capabilityMap);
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

  const exposes = [...(device.definition?.exposes || []), ...addProperties];
  const isMissing = (property: string) => !exposes.some((e) => e.property === property);

  // Properties that Z2M reports for every device without exposing them
  if (!isGroup) {
    if (isMissing('last_seen')) {
      exposes.push({
        type: 'text', name: 'last_seen', property: 'last_seen', access: 1,
      } as any);
    }
    if (isMissing('linkquality')) {
      exposes.push({
        type: 'numeric', name: 'linkquality', property: 'linkquality', access: 1,
      } as any);
    }
  }

  // Add dynamically discovered properties missing from Z2M exposes. A group reports the state of
  // what it can be commanded to do, e.g. state when its member only exposes state_1, so it is settable.
  discoveredProperties.forEach((prop) => {
    if (isMissing(prop)) exposes.push({ name: prop, property: prop, access: isGroup ? 7 : 1 } as any);
  });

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

// Measurements a light itself can report, with any sub-capability: its energy use, its own state and
// the generic values. Any other measurement, such as CO2 or PM2.5, makes a device with a light
// expose a sensor with a status light, not a light.
const LIGHT_MEASUREMENTS = ['measure_power', 'measure_voltage', 'measure_voltage_mv', 'measure_current', 'measure_linkquality', 'measure_battery', 'measure_value'];
const LIGHT_TEMPERATURES = ['measure_temperature.device', 'measure_temperature.internal'];

export function measuresSomething(device: Z2MDevice) {
  return Object.values(mapCapabilities(device)).some((mapping) => mapping.homeyCapabilities
    .some((cap) => cap.startsWith('measure_') && !LIGHT_MEASUREMENTS.includes(cap.split('.')[0])
      && !LIGHT_TEMPERATURES.includes(cap)));
}

// The properties of the exposes and of their direct features
export function exposedProperties(device: Z2MDevice): Set<string> {
  const properties = new Set<string>();
  device.definition?.exposes?.forEach((expose) => {
    if (expose.property) properties.add(expose.property);
    expose.features?.forEach((feature) => {
      if (feature.property) properties.add(feature.property);
    });
  });
  return properties;
}

// The class from the exposes alone: what the device can be controlled as, else what it senses
function classFromExposes(device: Z2MDevice): ClassIcon | null {
  const types = new Set((device.definition?.exposes || []).map((expose) => expose.type));
  const properties = exposedProperties(device);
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
