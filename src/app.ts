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

sourceMapSupport.install();

// Minimal type for manifest flow action entries
interface ManifestFlowAction {
  id: string;
  args?: Array<{ filter?: string }>;
}

// Minimal type for manifest flow condition entries
interface ManifestFlowCondition {
  id: string;
  args?: Array<{ filter?: string }>;
}

// Action cards that are registered with their own listener instead of the generic capability one
const CUSTOM_ACTIONS = ['custom_payload_set'];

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

    const actionListeners: Record<string, Homey.FlowCardAction> = {};
    const actionList = this.manifest.flow.actions as ManifestFlowAction[];

    actionList.forEach((action) => {
      // actions that get their own listener further down
      if (CUSTOM_ACTIONS.includes(action.id)) return;

      // actions for bridge
      if (action.args?.[0]?.filter?.includes('driver_id=bridge')) {
        this.log('setting up Bridge action listener', action.id);
        actionListeners[action.id] = this.homey.flow.getActionCard(action.id);
        actionListeners[action.id].registerRunListener(async (args) => {
          try {
            const method = (args.device as any)[action.id];
            if (typeof method === 'function') {
              await method.call(args.device, args.val, 'flow');
            } else {
              throw new Error(`Action ${action.id} is not implemented on this device`);
            }
          } catch (error) {
            this.error(error);
          }
        });
        return; // Skip device/group registration for bridge actions
      }

      // actions for device or group
      this.log('setting up action listener', action.id);
      actionListeners[action.id] = this.homey.flow.getActionCard(action.id);
      actionListeners[action.id].registerRunListener(async (args) => {
        try {
          const device = args.device as Zigbee2MQTTDevice;
          await device.setCapabilityCommand(action.id, args.val, 'flow');
        } catch (error) {
          this.error(error);
        }
      });
    });

    // add custom payload action
    this.log('setting up action listener custom_payload_set');
    actionListeners.custom_payload_set = this.homey.flow.getActionCard('custom_payload_set');
    actionListeners.custom_payload_set.registerRunListener(async (args) => {
      try {
        await args.device.setCustomPayload(args.val, 'flow');
      } catch (error) {
        this.error(error);
      }
    });

    // Register condition cards
    this.registerFlowConditions();
  }

  registerFlowConditions() {
    const conditionListeners: Record<string, Homey.FlowCardCondition> = {};
    const conditionList = this.manifest.flow.conditions as ManifestFlowCondition[] | undefined;

    if (!conditionList) return;

    conditionList.forEach((condition) => {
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
      conditionListeners[condition.id] = this.homey.flow.getConditionCard(condition.id);
      conditionListeners[condition.id].registerRunListener(async (args) => {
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
