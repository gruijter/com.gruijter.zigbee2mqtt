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

import sourceMapSupport from 'source-map-support';
import Homey from 'homey';
import Zigbee2MQTTDevice from './drivers/Zigbee2MQTTDevice';
import { FlowValue } from './capabilitymap';

sourceMapSupport.install();

// Minimal type for manifest flow action entries
interface ManifestFlowAction {
  id: string;
  args?: Array<{ filter?: string, type?: string }>;
}

// Minimal type for manifest flow condition entries
interface ManifestFlowCondition {
  id: string;
  args?: Array<{ filter?: string }>;
}

// Action cards that are registered with their own listener instead of the generic capability one
const CUSTOM_ACTIONS = ['custom_payload_set', 'enum_set', 'value_set', 'status_set'];

// Condition cards that are registered with their own listener
const CUSTOM_CONDITIONS = ['enum_is', 'value_compare', 'status_is', 'text_is'];

const matches = (query: string, ...texts: string[]) => texts
  .some((text) => text.toLowerCase().includes(query.toLowerCase()));

const IS_ON_SUFFIX = '_is_on';

// Returns the first capability from a card device filter, e.g. 'driver_id=device&capabilities=onoff.l1'
function capabilityFromFilter(args?: Array<{ filter?: string }>): string | null {
  const match = args?.[0]?.filter?.match(/capabilities=([A-Za-z0-9_.]+)/);
  return match ? match[1] : null;
}

module.exports = class MyApp extends Homey.App {

  async onInit() {
    try {
      this.registerFlowListeners();
      this.homey.setMaxListeners(1000); // Support large networks
      this.registerFlowTriggers();
      this.log('App has been initialized');
    } catch (error) {
      this.error(error);
    }
  }

  async onUninit() {
    this.log('app onUninit');
  }

  registerFlowListeners() {
    // custom action cards
    // const setDimL1 = this.homey.flow.getActionCard('set_dim.l1');
    // setDimL1.registerRunListener((args) => args.device.setCommand({ brightness_l1: Number(args.dim) * 254 }, 'flow'));

    const actionList = this.manifest.flow.actions as ManifestFlowAction[];

    actionList.forEach((action) => {
      // actions that get their own listener further down
      if (CUSTOM_ACTIONS.includes(action.id)) return;

      // actions for bridge
      if (action.args?.[0]?.filter?.includes('driver_id=bridge')) {
        this.log('setting up Bridge action listener', action.id);
        this.homey.flow.getActionCard(action.id).registerRunListener(async (args) => {
          const method = (args.device as any)[action.id];
          if (typeof method !== 'function') throw new Error(`Action ${action.id} is not implemented on this device`);
          await method.call(args.device, args.val, 'flow');
        });
        return; // Skip device/group registration for bridge actions
      }

      // actions for device or group. A number argument is the Z2M value itself, so it can be
      // checked against the range of the device.
      const checkRange = action.args?.some((arg) => arg.type === 'number');
      this.log('setting up action listener', action.id);
      const card = this.homey.flow.getActionCard(action.id);
      card.registerRunListener(async (args) => {
        const device = args.device as Zigbee2MQTTDevice;
        if (checkRange) device.checkRange(action.id, args.val);
        // an autocomplete argument holds the chosen item, its id is the value
        const value = typeof args.val === 'object' && args.val !== null ? args.val.id : args.val;
        await device.setCapabilityCommand(action.id, value, 'flow');
      });
      // an autocomplete argument lists the device's own values of the enum capability
      if (action.args?.some((arg) => arg.type === 'autocomplete')) {
        card.registerArgumentAutocompleteListener('val', async (query, args) => {
          const device = args.device as Zigbee2MQTTDevice;
          const language = this.homey.i18n.getLanguage();
          return device.enumCapabilityValues(action.id)
            .map((v) => ({ id: v.id, name: v.title[language] ?? v.title.en ?? v.id }))
            .filter((v) => matches(query, v.name, v.id));
        });
      }
    });

    // add custom payload action
    this.log('setting up action listener custom_payload_set');
    this.homey.flow.getActionCard('custom_payload_set').registerRunListener(async (args) => {
      await args.device.setCustomPayload(args.val, 'flow');
    });

    // Register condition cards
    this.registerFlowConditions();
    this.registerEnumCards();
    this.registerValueCards();
  }

  // Generic cards for the enums of a device, with the values the device itself knows
  registerEnumCards() {
    const properties = (kind: 'readable' | 'settable') => async (query: string, args: any) => {
      const device = args.device as Zigbee2MQTTDevice;
      return device.flowEnums()
        .filter((e) => e[kind] && matches(query, e.label, e.property))
        .map((e) => ({ name: e.label, description: e.property, id: e.property }));
    };
    const values = async (query: string, args: any) => {
      const device = args.device as Zigbee2MQTTDevice;
      const flowEnum = device.flowEnums().find((e) => e.property === args.property?.id);
      return (flowEnum?.values || [])
        .filter((value) => matches(query, String(value)))
        .map((value) => ({ name: String(value), id: value }));
    };

    this.homey.flow.getActionCard('enum_set')
      .registerArgumentAutocompleteListener('property', properties('settable'))
      .registerArgumentAutocompleteListener('value', values)
      .registerRunListener(async (args) => {
        await (args.device as Zigbee2MQTTDevice).setEnumCommand(args.property.id, args.value.id, 'flow');
      });

    this.homey.flow.getConditionCard('enum_is')
      .registerArgumentAutocompleteListener('property', properties('readable'))
      .registerArgumentAutocompleteListener('value', values)
      .registerRunListener(async (args) => {
        const current = (args.device as Zigbee2MQTTDevice).getEnumValue(args.property.id);
        return current !== undefined && String(current) === String(args.value.id);
      });

    this.homey.flow.getDeviceTriggerCard('enum_changed')
      .registerArgumentAutocompleteListener('property', properties('readable'))
      .registerArgumentAutocompleteListener('value', values)
      .registerRunListener(async (args, state) => args.property.id === state.property
        && String(args.value.id) === String(state.value));
  }

  // Generic cards for the numbers, on/offs and texts of a device
  registerValueCards() {
    const properties = (type: FlowValue['type'], kind: 'readable' | 'settable') => async (query: string, args: any) => {
      const device = args.device as Zigbee2MQTTDevice;
      return device.flowValues()
        .filter((v) => v.type === type && v[kind] && matches(query, v.label, v.property))
        .map((v) => ({ name: v.label, description: v.unit ? `${v.property} (${v.unit})` : v.property, id: v.property }));
    };
    const current = (args: any) => (args.device as Zigbee2MQTTDevice).getFlowValue(args.property.id);

    this.homey.flow.getDeviceTriggerCard('value_changed')
      .registerArgumentAutocompleteListener('property', properties('numeric', 'readable'))
      .registerRunListener(async (args, state) => args.property.id === state.property);
    this.homey.flow.getDeviceTriggerCard('status_changed')
      .registerArgumentAutocompleteListener('property', properties('binary', 'readable'))
      .registerRunListener(async (args, state) => args.property.id === state.property && args.state === state.state);
    this.homey.flow.getDeviceTriggerCard('text_changed')
      .registerArgumentAutocompleteListener('property', properties('text', 'readable'))
      .registerRunListener(async (args, state) => args.property.id === state.property);

    this.homey.flow.getConditionCard('value_compare')
      .registerArgumentAutocompleteListener('property', properties('numeric', 'readable'))
      .registerRunListener(async (args) => {
        const value = current(args);
        if (value === undefined || value === null) return false;
        return args.comparison === 'greater' ? Number(value) > args.value : Number(value) < args.value;
      });
    this.homey.flow.getConditionCard('status_is')
      .registerArgumentAutocompleteListener('property', properties('binary', 'readable'))
      .registerRunListener(async (args) => {
        const flowValue = (args.device as Zigbee2MQTTDevice).flowValues().find((v) => v.property === args.property.id);
        return flowValue !== undefined && current(args) === flowValue.valueOn;
      });
    this.homey.flow.getConditionCard('text_is')
      .registerArgumentAutocompleteListener('property', properties('text', 'readable'))
      .registerRunListener(async (args) => String(current(args) ?? '') === args.value);

    this.homey.flow.getActionCard('value_set')
      .registerArgumentAutocompleteListener('property', properties('numeric', 'settable'))
      .registerRunListener(async (args) => {
        await (args.device as Zigbee2MQTTDevice).setFlowValue(args.property.id, args.value, 'flow');
      });
    this.homey.flow.getActionCard('status_set')
      .registerArgumentAutocompleteListener('property', properties('binary', 'settable'))
      .registerRunListener(async (args) => {
        const device = args.device as Zigbee2MQTTDevice;
        const flowValue = device.flowValues().find((v) => v.property === args.property.id);
        if (!flowValue) throw Error(`${args.property.id} is not settable`);
        await device.setFlowValue(args.property.id, args.state === 'on' ? flowValue.valueOn : flowValue.valueOff, 'flow');
      });
  }

  registerFlowConditions() {
    const conditionList = this.manifest.flow.conditions as ManifestFlowCondition[] | undefined;

    if (!conditionList) return;

    conditionList.forEach((condition) => {
      if (CUSTOM_CONDITIONS.includes(condition.id)) return;
      // All condition cards are '<capability>_is_on' and check for a true value. A card in another
      // format needs its own listener: skip it here, so it fails loudly instead of silently
      // evaluating the wrong capability.
      if (!condition.id.endsWith(IS_ON_SUFFIX)) {
        this.log('skipping condition listener with unsupported format', condition.id);
        return;
      }
      // Prefer the capability from the card filter, and fall back to the card id
      const capabilityName = capabilityFromFilter(condition.args)
        || condition.id.slice(0, -IS_ON_SUFFIX.length);

      this.log('setting up condition listener', condition.id, `(capability ${capabilityName})`);
      this.homey.flow.getConditionCard(condition.id).registerRunListener(async (args) => {
        try {
          const device = args.device as Zigbee2MQTTDevice;
          return device.getCapabilityValue(capabilityName) === true;
        } catch (error) {
          this.error(error);
          return false;
        }
      });
    });
  }

  registerFlowTriggers() {
    // custom trgger cards
    const actionEventReceived = this.homey.flow.getDeviceTriggerCard('action_event_received');
    actionEventReceived.registerRunListener(async (args, state) => {
      return args.event === state.event;
    });
  }

};
