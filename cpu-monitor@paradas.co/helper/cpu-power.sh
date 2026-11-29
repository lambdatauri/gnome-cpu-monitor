#!/bin/sh
# Publishes averaged CPU package/core power (W) from root-only RAPL counters
# to /run/cpu-power/watts as "<package> <core>", without exposing raw counters.
RAPL=/sys/class/powercap/intel-rapl:0
OUT=/run/cpu-power
INTERVAL=2

range=$(cat "$RAPL/max_energy_range_uj")
core_range=$(cat "$RAPL/intel-rapl:0:0/max_energy_range_uj" 2>/dev/null || echo "$range")
prev=$(cat "$RAPL/energy_uj")
prev_core=$(cat "$RAPL/intel-rapl:0:0/energy_uj" 2>/dev/null || echo 0)

while sleep "$INTERVAL"; do
    now=$(cat "$RAPL/energy_uj")
    now_core=$(cat "$RAPL/intel-rapl:0:0/energy_uj" 2>/dev/null || echo 0)
    awk -v a="$prev" -v b="$now" -v r="$range" -v ca="$prev_core" -v cb="$now_core" -v cr="$core_range" -v t="$INTERVAL" \
        'BEGIN { d = b - a; if (d < 0) d += r; c = cb - ca; if (c < 0) c += cr;
                 printf "%.1f %.1f\n", d / t / 1e6, c / t / 1e6 }' > "$OUT/watts.tmp"
    mv "$OUT/watts.tmp" "$OUT/watts"
    prev=$now
    prev_core=$now_core
done
