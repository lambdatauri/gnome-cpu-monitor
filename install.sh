#!/usr/bin/env bash
set -euo pipefail

uuid='cpu-monitor@lambdatauri.dev'
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/$uuid"
extensions_dir="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
destination="$extensions_dir/$uuid"

mkdir -p -- "$extensions_dir"
if [[ -e "$destination" || -L "$destination" ]]; then
    if [[ ! -L "$destination" || ! "$destination" -ef "$source_dir" ]]; then
        printf 'Back up and move the existing installation at %s before running this script.\n' "$destination" >&2
        exit 1
    fi
else
    ln -sT -- "$source_dir" "$destination"
fi

if ! gnome-extensions enable "$uuid"; then
    printf 'Sign out and back in, then run: gnome-extensions enable %s\n' "$uuid"
fi
