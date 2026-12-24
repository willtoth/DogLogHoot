# HOOT logs for DogLog Studio

A [DogLog Studio](https://doglog.studio) extension that opens CTRE Phoenix 6 `.hoot` logs directly, without converting them to WPILOG first. It runs offline in Studio's parser sandbox and doesn't use any CTRE software.

This is an independent project, not affiliated with CTRE or DogLog.

## Install

1. Run `npm install` and `npm run build` to create `hoot-1.0.0.doglogx`.
2. In Studio, open **Settings → Manage extensions → Choose file**, select the file, and choose **Install**.
3. Drag a `.hoot` file into Studio.

## What it reads

HOOT compliancy 19 and 21 (Phoenix 26). Studio shows its own conversion instructions for other versions.

- **Custom signals** from `SignalLogger`, including arrays, structs and struct arrays, under the names they were logged with. Raw byte signals are skipped, since Studio has no type for them.
- **Device signals**, as `/Phoenix6/<bus>/<device>-<id>/<signal>`:

| Device | Signals |
| --- | --- |
| TalonFX | Status, closed loop, faults, version, motor constants, `Timestamp`, `ResetCount` |
| CANcoder (CAN FD) | Velocity, position, absolute position, supply voltage, magnet health, version, common faults |
| Pigeon 2 (CAN FD) | Orientation, quaternion, gravity, angular velocity, acceleration, accumulated gyro, raw magnetic field, temperature, supply voltage, version, common faults |
| CANdle | Supply voltage, 5 V rail voltage, temperature, version, common faults |

Status signals from other devices (such as CANrange, CANdi and TalonFXS), and from CANcoder and Pigeon 2 on a classic CAN bus like the roboRIO's, aren't decoded. For those, convert the log with owlet or Tuner X.

Studio can't show NaN, infinity, or integers past 2^53. Samples with NaN or infinity are left out with a warning. A signal with larger integers is shown as doubles.

## Develop

```sh
npm test            # fixtures, synthetic logs and damaged files
npm run typecheck
npm run dev         # rebuilds on save
```

With `npm run dev` running, connect Studio to `http://localhost:5174/manifest.json` under **Settings → Manage extensions → Development**.

| File | Contents |
| --- | --- |
| `src/huffman.ts` | Entropy decoding |
| `src/decoder.ts` | Records, custom signals, device frames |
| `src/catalog.ts` | Bit layouts of device signals. Add devices here. |
| `src/output.ts` | Checks values against Studio's rules and registers them |

## Credits

The decoder is ported from [wpilog2json](https://github.com/tervay/wpilog2json), and the CANcoder, Pigeon 2 and CANdle layouts from [hoot-polars](https://github.com/willtoth/hoot-polars). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
