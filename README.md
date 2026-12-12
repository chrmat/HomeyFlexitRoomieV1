# Flexit Roomie V1 for Homey

A Homey Apps SDK v3 port for **Homey Pro (Early 2023), firmware 13.6.0 or later**. It sends EcoVent v1 UDP packets over the LAN and does not require Home Assistant, a Flexit account, or an internet connection for fan control. Newer **EcoVent v2** devices are not supported. This is not an official Flexit app.

## Install for testing

On a computer that can reach your Homey, install Node.js and the Homey CLI (`npm install -g homey`). In this checkout:

```sh
homey login
homey select
homey app install
```

Select your **Homey Pro (Early 2023)**. `homey app install` is a sideload and leaves the app installed. For live logs instead, use `homey app run --remote`; stopping that session uninstalls the development app. Do not use `--clean` unless you intend to clear app data.

In the Homey mobile app, add **Flexit Roomie WiFi V1**. Enter the fan’s IPv4 address and UDP port (usually `4000`) and choose **Test and add fan**. Homey must be able to reach the fan on the LAN. A DHCP reservation is recommended; if the address changes, remove and re-add the device using the new address.

## Controls

- Power and three speed levels. Selecting a speed also powers the fan on. Manual speed set elsewhere is shown as read-only.
- Ventilation, heat recovery, and air supply modes.
- Relative humidity when the fan provides a valid reading.
- Optional boost on units that report it at pairing. Boost writes are inferred by upstream and may not be supported by every fan. The app reads back the state and reports a failure if the fan does not confirm it.
- The app reads the fan at startup, after writes, and about every 30 seconds; unanswered polls mark the device unavailable.

## Verify

```sh
npm test
homey app validate --level debug
```

The test suite uses a simulated EcoVent v1 UDP fan; it does not replace a live pairing and control check. For a hardware smoke test: confirm humidity, test power and all speed/mode settings, verify boost if the tile appears, and check that the app reflects a change made in the vendor app. Restore the original fan settings when done.

Protocol implementation adapted from [Banzhee/ha-flexit-roomie](https://github.com/Banzhee/ha-flexit-roomie/tree/e9717ddd32f05deb3b5b2c3ae67c78a53b0d70f2), MIT, copyright Kristoffer Halvarp. See [LICENSE](LICENSE).
