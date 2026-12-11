# Tests

Run with `npm test`. That compiles `src/` to `.homeybuild/` first, because the tests import the
compiled JavaScript: everything under test is a pure function over plain data, so no Homey runtime
and no device are needed.

| File | Covers |
| --- | --- |
| `capabilitymap.test.js` | `mapCapabilities`, `getCapabilityConverters`, `isPropertySupported`: which Homey capabilities an exposes list produces, and the value conversion both ways |
| `classandicon.test.js` | `mapClassAndIcon`: the description keywords, their precedence, the exposed property fallback, and whether every icon it can return exists in both driver asset folders |
| `color.test.js` | The colour conversions: HSB to RGB, hue/saturation to xy and back |
| `corpus.test.js` | Every device definition Zigbee2MQTT ships: nothing throws, the signature is stable, every class is selectable, and the mapping of each device matches `corpus.snapshot.json` |
| `manifest.test.js` | The capability map against the composed `app.json`: undefined capabilities, dead flow cards, unused capability definitions, and capabilities with no way to use them in a flow |
| `remainingseconds.test.js` | `remainingSeconds`: the permit join countdown |
| `stalereport.test.js` | `StaleReportFilter`: skipping old values Zigbee2MQTT repeats just after a command |
| `synccapabilities.test.js` | `syncCapabilities`: the capability migration shared by the bridge, device and group, with a fake device |

Adding a device mapping usually means `capabilitymap.test.js` (if the conversion is not a plain
pass-through) and nothing else: `manifest.test.js` checks the flow cards for every capability on
its own. When a capability is deliberately left without a trigger card, add it to
`NO_TRIGGER_BY_DESIGN` in `manifest.test.js` and to the comment in `src/capabilitymap.ts`.

After a mapping change or a `zigbee-herdsman-converters` upgrade the snapshot test lists the
devices that changed. If intended, run `UPDATE_SNAPSHOT=1 npm test` and review the diff.
