# CPU / GPU Monitor

A GNOME Shell top-bar extension for CPU usage, temperature, and clock speed. The dropdown includes history graphs, memory usage, and NVIDIA GPU telemetry when `nvidia-smi` is available.

The extension supports GNOME Shell 45 through 51. Startup was verified on GNOME Shell 51.1.

![CPU and GPU history graphs and memory readings in the GNOME Shell dropdown](docs/cpu-gpu-monitor.png)

## Install

[Open the installation guide](https://lambdatauri.github.io/gnome-cpu-monitor/).

Run from this checkout in your GNOME session.

```sh
./install.sh
```

The installer links the checkout into your user extensions directory and enables the extension. If you already have a standalone copy, move it to a backup location outside the extensions directory first. Sign out and back in so GNOME loads the linked extension on its next startup.

### Upgrade from the previous extension ID

If you already use `cpu-monitor@paradas.co`, disable it before installing this version.

```sh
gnome-extensions disable cpu-monitor@paradas.co
```

If you installed from an existing checkout, pull the update and run `./install.sh` again. After signing back in, run `gnome-extensions enable cpu-monitor@lambdatauri.dev` if needed. Your electricity rate settings and energy history carry over.

## Optional CPU power readings

On systems with Linux `intel-rapl:0` counters, the bundled systemd helper samples CPU package and core power. Install it only if you want those readings.

```sh
sudo install -m 0755 cpu-monitor@lambdatauri.dev/helper/cpu-power.sh /usr/local/bin/cpu-power.sh
sudo install -m 0644 cpu-monitor@lambdatauri.dev/helper/cpu-power.service /etc/systemd/system/cpu-power.service
sudo systemctl daemon-reload
sudo systemctl enable --now cpu-power.service
```

The helper publishes averaged watts to `/run/cpu-power/watts`. Adjust the electricity price, currency, and extra baseline watts in `~/.config/cpu-monitor/config.json`.

```json
{
  "price_per_kwh": 0.17,
  "currency": "$",
  "extra_watts": 0
}
```
