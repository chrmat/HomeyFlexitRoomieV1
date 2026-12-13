# Flexit Roomie V1 for Homey

A Homey Apps SDK v3 port for **Homey Pro (Early 2023), firmware 13.6.0 or later**. It sends EcoVent v1 UDP packets over the LAN and does not require Home Assistant, a Flexit account, or an internet connection for fan control. Newer **EcoVent v2** devices are not supported. This is not an official Flexit app.

## Install for testing

On a computer that can reach your Homey, install Node.js 24+ and the Homey CLI (`npm install -g homey`). In this checkout:

```sh
homey login
homey select
homey app install
```

Select your **Homey Pro (Early 2023)**. `homey app install` is a sideload and leaves the app installed. For live logs instead, use `homey app run --remote`; stopping that session uninstalls the development app. Do not use `--clean` unless you intend to clear app data.

In the Homey mobile app, add **Flexit Roomie WiFi V1**. Enter the fan’s IPv4 address and UDP port (usually `4000`) and choose **Test and add fan**. Homey must be able to reach the fan on the LAN. A DHCP reservation is recommended; if the address changes, edit it in the device’s advanced settings. The new endpoint is checked before switching. Keep the same physical fan to preserve its capabilities.

## Controls

- Power and three speed levels. Selecting a speed also powers the fan on. Manual speed set elsewhere is shown as a read-only percentage while manual mode is active.
- Ventilation, heat recovery, and air supply modes.
- Relative humidity when the fan provides a valid reading.
- Optional boost on units that report it at pairing. Boost writes are inferred by upstream and may not be supported by every fan. The app reads back the state and reports a failure if the fan does not confirm it.
- The app reads the fan at startup, after writes, and every 30 seconds by default. Choose 10, 15, 30, 60 or 120 seconds per fan. Failed polls mark the fan unavailable and double the delay up to 5 minutes; success restores the selected interval. Last contact (UTC, minute precision) refreshes about every five minutes and on loss/recovery. Initial reads are staggered by 500 ms. Up to four pending or running controls/settings changes per fan are accepted; further requests return a busy error. Polling continues independently of that limit.

## Homey Flow

Use **When** speed, airflow or boost changes; **And** to check the current speed, mode or boost; **Then** to set speed, airflow or boost. Boost cards require a fan that reports boost at pairing. Power and humidity use Homey’s built-in capabilities. Selecting a speed powers the fan on, so take that into account when creating humidity automations.

## Norsk – første test

1. Kjør installasjonskommandoene over fra riktig gren. Velg Homey Pro (Early 2023). Ikke bruk `--clean` ved oppgradering.
2. Legg til én Flexit Roomie WiFi V1. Skriv inn viftens lokale IPv4-adresse og UDP-port (vanligvis 4000). Velg **Test og legg til vifte**. Gi hver vifte et eget navn.
3. Sammenlign luftfuktighet og modus med Flexit-appen. Sjekk **Siste kontakt (UTC)** (oppdateres omtrent hvert femte minutt og ved brudd eller gjenoppretting) og test av/på, hastighet og luftstrøm. Gjenopprett opprinnelige innstillinger etter testen.
4. Prøv et Flow-kort manuelt før du aktiverer automatiseringer. Boost er eksperimentell: sjekk at viften faktisk reagerer. IP-adresse, port og oppdateringsintervall kan endres under avanserte enhetsinnstillinger.

## Verify

```sh
npm test
homey app validate --level verified
```

The test suite uses a simulated EcoVent v1 UDP fan; it does not replace a live pairing and control check. For a hardware smoke test: confirm humidity, test power and all speed/mode settings, verify boost if the tile appears, and check that the app reflects a change made in the vendor app. Restore the original fan settings when done.

Protocol implementation adapted from [Banzhee/ha-flexit-roomie](https://github.com/Banzhee/ha-flexit-roomie/tree/e9717ddd32f05deb3b5b2c3ae67c78a53b0d70f2), MIT, copyright Kristoffer Halvarp. See [LICENSE](LICENSE).
