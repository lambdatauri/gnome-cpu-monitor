import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const REFRESH_SECONDS = 2;
const HISTORY = 150; // samples (5 min at 2s)
const TEMP_SENSORS = ['k10temp', 'coretemp', 'zenpower', 'cpu_thermal'];
// Tailwind 400 shades: rose, sky, violet
const COLORS = {
    temp: [0.984, 0.443, 0.522],
    usage: [0.220, 0.741, 0.973],
    freq: [0.655, 0.545, 0.980],
};

const decoder = new TextDecoder();

function readFile(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decoder.decode(bytes) : null;
    } catch {
        return null;
    }
}

function findTempSensors() {
    // Returns [{label, path}], first entry is the main CPU temp
    for (let i = 0; i < 32; i++) {
        const dir = `/sys/class/hwmon/hwmon${i}`;
        const name = readFile(`${dir}/name`)?.trim();
        if (name === undefined)
            continue;
        if (!TEMP_SENSORS.includes(name))
            continue;
        const sensors = [];
        for (let j = 1; j < 32; j++) {
            if (!GLib.file_test(`${dir}/temp${j}_input`, GLib.FileTest.EXISTS))
                continue;
            const label = readFile(`${dir}/temp${j}_label`)?.trim() ?? `temp${j}`;
            sensors.push({label, path: `${dir}/temp${j}_input`});
        }
        if (sensors.length)
            return sensors;
    }
    return [];
}

function readTemp(path) {
    const v = parseInt(readFile(path));
    return Number.isNaN(v) ? null : v / 1000;
}

function readCpuTimes() {
    const line = readFile('/proc/stat')?.split('\n')[0];
    if (!line)
        return null;
    const f = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = f[3] + (f[4] ?? 0);
    const total = f.slice(0, 8).reduce((a, b) => a + b, 0);
    return {idle, total};
}

function readFreqs() {
    const text = readFile('/proc/cpuinfo');
    if (!text)
        return null;
    const mhz = [...text.matchAll(/^cpu MHz\s*:\s*([\d.]+)/gm)].map(m => parseFloat(m[1]));
    if (!mhz.length)
        return null;
    return {
        avg: mhz.reduce((a, b) => a + b, 0) / mhz.length,
        max: Math.max(...mhz),
    };
}

function readMem() {
    const text = readFile('/proc/meminfo');
    if (!text)
        return null;
    const kb = key => {
        const m = text.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'));
        return m ? parseInt(m[1]) : 0;
    };
    const total = kb('MemTotal');
    const used = total - kb('MemAvailable');
    const swapTotal = kb('SwapTotal');
    const swapUsed = swapTotal - kb('SwapFree');
    return {
        total, used, swapTotal, swapUsed,
        percent: total ? 100 * used / total : 0,
        cached: kb('Cached') + kb('Buffers'),
    };
}

function readCpuPower() {
    // Averaged watts published by helper/cpu-power.service: "<package> <core>"
    const f = readFile('/run/cpu-power/watts')?.trim().split(/\s+/).map(parseFloat);
    if (!f || Number.isNaN(f[0]))
        return null;
    return {pkg: f[0], core: Number.isNaN(f[1]) ? null : f[1]};
}

const CONFIG_PATH = GLib.build_filenamev([GLib.get_user_config_dir(), 'cpu-monitor', 'config.json']);
const STATE_PATH = GLib.build_filenamev([GLib.get_user_state_dir(), 'cpu-monitor', 'energy.json']);
const DEFAULT_CONFIG = {
    price_per_kwh: 0.17,
    currency: '$',
    // Watts not measured by sensors (motherboard, RAM, fans, drives, PSU loss)
    extra_watts: 0,
};

function readJson(path) {
    try {
        return JSON.parse(readFile(path));
    } catch {
        return null;
    }
}

function writeJson(path, data) {
    try {
        GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
        GLib.file_set_contents(path, JSON.stringify(data, null, 2));
    } catch (e) {
        console.error(`cpu-monitor: cannot write ${path}: ${e}`);
    }
}

function loadConfig() {
    const cfg = readJson(CONFIG_PATH);
    if (!cfg)
        writeJson(CONFIG_PATH, DEFAULT_CONFIG);
    return {...DEFAULT_CONFIG, ...cfg};
}

function localDate() {
    const now = GLib.DateTime.new_now_local();
    return {day: now.format('%F'), month: now.format('%Y-%m')};
}

const fmtGiB = kb => `${(kb / 1048576).toFixed(1)} GiB`;

function readMaxFreq() {
    const v = parseInt(readFile('/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq'));
    return Number.isNaN(v) ? 5000 : v / 1000;
}

function tempLevel(t) {
    if (t >= 85)
        return 'crit';
    if (t >= 70)
        return 'warn';
    return 'ok';
}

function readCpuName() {
    const m = readFile('/proc/cpuinfo')?.match(/^model name\s*:\s*(.+)$/m);
    return m ? m[1].replace(/^(AMD|Intel\(R\) Core\(TM\))\s+/, '').replace(/\s+\d+-Core Processor$/, '').trim() : 'CPU';
}

function roundedRect(cr, x, y, w, h, r) {
    r = Math.min(r, h / 2, w / 2);
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

function fgColor(actor) {
    const c = actor.get_theme_node().get_foreground_color();
    return [c.red / 255, c.green / 255, c.blue / 255];
}

const label = (text, cls, props = {}) => new St.Label({text, style_class: cls, y_align: Clutter.ActorAlign.CENTER, ...props});
const spacer = () => new St.Widget({x_expand: true});

function verticalBox(styleClass) {
    const box = new St.BoxLayout({style_class: styleClass, x_expand: true});
    if ('orientation' in box)
        box.orientation = Clutter.Orientation.VERTICAL;
    else
        box.vertical = true;
    return box;
}

const fmtGHz = mhz => `${(mhz / 1000).toFixed(2)} GHz`;

const NVIDIA_SMI = GLib.find_program_in_path('nvidia-smi');
const NVIDIA_QUERY = 'temperature.gpu,utilization.gpu,clocks.gr,clocks.max.gr,memory.used,memory.total,power.draw,name';

function readGpu() {
    // Resolves to {temp, usage, freq, maxFreq, memUsed, memTotal, power, name} or null
    if (!NVIDIA_SMI)
        return Promise.resolve(null);
    return new Promise(resolve => {
        try {
            const proc = Gio.Subprocess.new(
                [NVIDIA_SMI, `--query-gpu=${NVIDIA_QUERY}`, '--format=csv,noheader,nounits', '-i', '0'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    const f = out.trim().split(',').map(x => x.trim());
                    const n = i => {
                        const v = parseFloat(f[i]);
                        return Number.isNaN(v) ? null : v;
                    };
                    resolve({
                        temp: n(0), usage: n(1), freq: n(2), maxFreq: n(3),
                        memUsed: n(4), memTotal: n(5), power: n(6), name: f[7],
                    });
                } catch {
                    resolve(null);
                }
            });
        } catch {
            resolve(null);
        }
    });
}

const CpuIndicator = GObject.registerClass(
class CpuIndicator extends PanelMenu.Button {
    _init(path) {
        super._init(0.5, 'CPU Monitor');
        this._path = path;

        this._sensors = findTempSensors();
        this._maxFreq = readMaxFreq();
        this._prevTimes = readCpuTimes();
        this._history = [];
        this._gpuHistory = [];
        this._gpuMaxFreq = 3000;
        this._gpu = null;
        this._cpuNow = {};
        this._config = loadConfig();
        this._energy = readJson(STATE_PATH) ?? {};
        this._lastSave = 0;

        const box = new St.BoxLayout({style_class: 'cpu-mon-box'});
        this._cpuLabel = this._addPanelItem(box, 'cpu');
        this._ramLabel = this._addPanelItem(box, 'ram');
        if (NVIDIA_SMI)
            this._gpuLabel = this._addPanelItem(box, 'gpu');
        this.add_child(box);

        this._buildMenu();
        this._refresh();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_SECONDS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _icon(name, cls) {
        return new St.Icon({
            gicon: Gio.icon_new_for_string(`${this._path}/icons/${name}-symbolic.svg`),
            style_class: cls,
            y_align: Clutter.ActorAlign.CENTER,
        });
    }

    _addPanelItem(box, name) {
        box.add_child(this._icon(name, 'system-status-icon cpu-mon-icon'));
        const l = label('…', 'cpu-mon-label');
        box.add_child(l);
        return l;
    }

    // ── Menu building blocks ────────────────────────────────────────────

    _card(icon, title, subtitle) {
        const card = verticalBox('cm-card');
        const header = new St.BoxLayout({style_class: 'cm-header', x_expand: true});
        header.add_child(this._icon(icon, 'cm-header-icon'));
        header.add_child(label(title, 'cm-title'));
        const sub = label(subtitle ?? '', 'cm-subtitle');
        header.add_child(sub);
        header.add_child(spacer());
        const pill = label('', 'cm-pill');
        pill.visible = false;
        header.add_child(pill);
        card.add_child(header);
        this._cards.add_child(card);
        return {card, sub, pill};
    }

    _tiles(card, specs) {
        // specs: [[name, unit]]; unit renders inline after the value
        const row = new St.BoxLayout({style_class: 'cm-tiles', x_expand: true});
        row.layout_manager.homogeneous = true;
        const tiles = {};
        for (const [name, unit] of specs) {
            const tile = verticalBox('cm-tile');
            tile.add_child(label(name.toUpperCase(), 'cm-tile-label'));
            const valueRow = new St.BoxLayout({style_class: 'cm-tile-value-row'});
            const value = label('–', 'cm-tile-value');
            valueRow.add_child(value);
            if (unit)
                valueRow.add_child(label(unit, 'cm-tile-unit', {y_align: Clutter.ActorAlign.END}));
            tile.add_child(valueRow);
            const sub = label('', 'cm-tile-sub');
            sub.visible = false;
            tile.add_child(sub);
            row.add_child(tile);
            tiles[name] = {value, sub};
        }
        card.add_child(row);
        return tiles;
    }

    _graph(card, history, maxFreq) {
        const graph = new St.DrawingArea({name: 'cm-graph', style_class: 'cm-graph', x_expand: true});
        graph.connect('repaint', area => this._drawGraph(area, history(), maxFreq()));
        card.add_child(graph);

        const legend = new St.BoxLayout({style_class: 'cm-legend', x_expand: true});
        for (const [key, text] of [['temp', 'Temp'], ['usage', 'Load'], ['freq', 'Clock']]) {
            legend.add_child(label('●', `cm-dot cm-${key}`));
            legend.add_child(label(text, 'cm-legend-label'));
        }
        legend.add_child(spacer());
        legend.add_child(label('5 min', 'cm-legend-label'));
        card.add_child(legend);
        return graph;
    }

    _bar(card, title) {
        const row = new St.BoxLayout({style_class: 'cm-bar-row', x_expand: true});
        row.add_child(label(title, 'cm-bar-label'));
        row.add_child(spacer());
        const value = label('–', 'cm-bar-value');
        row.add_child(value);
        card.add_child(row);

        const bar = new St.DrawingArea({name: 'cm-bar', style_class: 'cm-bar', x_expand: true});
        bar._fraction = 0;
        bar.connect('repaint', area => this._drawBar(area));
        card.add_child(bar);
        return {value, bar};
    }

    _note(card) {
        const note = label('', 'cm-note', {x_expand: true});
        card.add_child(note);
        return note;
    }

    _buildMenu() {
        this.menu.box.add_style_class_name('cm-menu');
        // Single non-interactive item hosting all cards (raw children don't count for isEmpty())
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'cm-item'});
        this._cards = verticalBox('cm-cards');
        item.add_child(this._cards);
        this.menu.addMenuItem(item);

        // CPU
        const cpu = this._card('cpu', 'CPU', readCpuName());
        this._cpuTiles = this._tiles(cpu.card, [['Temp', '°C'], ['Load', '%'], ['Clock', 'GHz'], ['Power', 'W']]);
        this._cpuGraph = this._graph(cpu.card, () => this._history, () => this._maxFreq);
        this._cpuNote = this._note(cpu.card);

        // RAM
        const ram = this._card('ram', 'Memory');
        this._ramPill = ram.pill;
        this._ramBar = this._bar(ram.card, 'Used');
        this._swapBar = this._bar(ram.card, 'Swap');
        this._ramNote = this._note(ram.card);

        // GPU
        if (NVIDIA_SMI) {
            const gpu = this._card('gpu', 'GPU', '');
            this._gpuSub = gpu.sub;
            this._gpuTiles = this._tiles(gpu.card, [['Temp', '°C'], ['Load', '%'], ['Clock', 'GHz'], ['Power', 'W']]);
            this._gpuGraph = this._graph(gpu.card, () => this._gpuHistory, () => this._gpuMaxFreq);
            this._vramBar = this._bar(gpu.card, 'VRAM');
        }

        // Cost
        const cost = this._card('power', 'Energy cost');
        this._costTiles = this._tiles(cost.card, [['Now'], ['Today'], ['Month']]);
        const footer = new St.BoxLayout({style_class: 'cm-footer', x_expand: true});
        this._rateLabel = label('', 'cm-note');
        footer.add_child(this._rateLabel);
        footer.add_child(spacer());
        const edit = new St.Button({label: 'Edit rate', style_class: 'cm-button', can_focus: true});
        edit.connect('clicked', () => {
            loadConfig(); // ensure file exists
            this.menu.close();
            Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(CONFIG_PATH).get_uri(), null);
        });
        footer.add_child(edit);
        cost.card.add_child(footer);
    }

    _setTemp(tile, temp) {
        tile.value.text = temp != null ? `${Math.round(temp)}` : '–';
        tile.value.style_class = `cm-tile-value ${temp != null ? `cm-${tempLevel(temp)}` : ''}`;
    }

    _setBar({value, bar}, fraction, text) {
        value.text = text;
        bar._fraction = Math.max(0, Math.min(1, fraction));
        bar.queue_repaint();
    }

    // ── Data refresh ────────────────────────────────────────────────────

    _refresh() {
        const temps = this._sensors.map(s => ({label: s.label, value: readTemp(s.path)}));
        const temp = temps[0]?.value ?? null;

        let usage = null;
        const times = readCpuTimes();
        if (times && this._prevTimes) {
            const dt = times.total - this._prevTimes.total;
            const di = times.idle - this._prevTimes.idle;
            usage = dt > 0 ? Math.max(0, Math.min(100, 100 * (1 - di / dt))) : 0;
        }
        this._prevTimes = times;

        const freq = readFreqs();

        this._history.push({temp, usage, freq: freq?.avg ?? null});
        if (this._history.length > HISTORY)
            this._history.shift();

        const power = readCpuPower();
        this._cpuNow = {temp, usage, freq: freq?.avg ?? null, power: power?.pkg ?? null};
        this._mem = readMem();
        this._updateLabel();

        const t = this._cpuTiles;
        this._setTemp(t.Temp, temp);
        t.Load.value.text = usage != null ? `${Math.round(usage)}` : '–';
        t.Clock.value.text = freq ? (freq.avg / 1000).toFixed(2) : '–';
        t.Power.value.text = power ? `${Math.round(power.pkg)}` : '–';
        const extras = temps.slice(1).filter(x => x.value != null).map(x => `${x.label} ${Math.round(x.value)}°`);
        if (freq)
            extras.push(`Peak ${(freq.max / 1000).toFixed(2)} GHz`);
        if (!power)
            extras.push('Power helper not running');
        this._cpuNote.text = extras.join('  ·  ');

        const m = this._mem;
        if (m) {
            this._ramPill.visible = true;
            this._ramPill.text = `${Math.round(m.percent)}%`;
            this._ramPill.style_class = 'cm-pill cm-neutral';
            this._setBar(this._ramBar, m.used / m.total, `${fmtGiB(m.used)} / ${fmtGiB(m.total)}`);
            this._setBar(this._swapBar, m.swapTotal ? m.swapUsed / m.swapTotal : 0,
                m.swapTotal ? `${fmtGiB(m.swapUsed)} / ${fmtGiB(m.swapTotal)}` : 'none');
            this._ramNote.text = `Cache ${fmtGiB(m.cached)}`;
        }

        if (this.menu.isOpen)
            this._cpuGraph.queue_repaint();

        this._refreshGpu();
        this._updateCost(power?.pkg ?? null);
    }

    _updateCost(cpuWatts) {
        // Integrates measured CPU package + GPU board power into daily/monthly kWh
        const {day, month} = localDate();
        const e = this._energy;
        if (e.day !== day) {
            e.day = day;
            e.dayWh = 0;
        }
        if (e.month !== month) {
            e.month = month;
            e.monthWh = 0;
        }

        const cfg = this._config;
        const measured = (cpuWatts ?? 0) + (this._gpu?.power ?? 0);
        const watts = measured ? measured + cfg.extra_watts : null;
        if (watts) {
            const wh = watts * REFRESH_SECONDS / 3600;
            e.dayWh += wh;
            e.monthWh += wh;
        }

        const now = GLib.get_monotonic_time() / 1e6;
        if (now - this._lastSave > 60) {
            writeJson(STATE_PATH, e);
            this._lastSave = now;
        }

        const money = kwh => {
            const v = kwh * cfg.price_per_kwh;
            return `${cfg.currency}${v.toFixed(v < 1 ? 3 : 2)}`;
        };
        const t = this._costTiles;
        const tile = (tl, value, sub) => {
            tl.value.text = value;
            tl.sub.text = sub;
            tl.sub.visible = true;
        };
        tile(t.Now, watts != null ? money(watts / 1000) : '–', watts != null ? `per hour · ${watts.toFixed(0)} W` : 'no data');
        tile(t.Today, money(e.dayWh / 1000), `${(e.dayWh / 1000).toFixed(2)} kWh`);
        tile(t.Month, money(e.monthWh / 1000), `${(e.monthWh / 1000).toFixed(2)} kWh`);
        this._rateLabel.text = `${cfg.currency}${cfg.price_per_kwh}/kWh${cfg.extra_watts ? ` · +${cfg.extra_watts} W base` : ''}`;
    }

    async _refreshGpu() {
        if (!NVIDIA_SMI || this._gpuPending)
            return;
        this._gpuPending = true;
        const g = await readGpu();
        this._gpuPending = false;
        if (this._destroyed)
            return;

        this._gpu = g;
        if (g?.maxFreq)
            this._gpuMaxFreq = g.maxFreq;
        this._gpuHistory.push({temp: g?.temp ?? null, usage: g?.usage ?? null, freq: g?.freq ?? null});
        if (this._gpuHistory.length > HISTORY)
            this._gpuHistory.shift();
        this._updateLabel();

        this._gpuSub.text = g?.name?.replace(/^NVIDIA\s+(GeForce\s+)?/, '') ?? 'nvidia-smi failed';
        const t = this._gpuTiles;
        this._setTemp(t.Temp, g?.temp ?? null);
        t.Load.value.text = g?.usage != null ? `${Math.round(g.usage)}` : '–';
        t.Clock.value.text = g?.freq != null ? (g.freq / 1000).toFixed(2) : '–';
        t.Power.value.text = g?.power != null ? `${Math.round(g.power)}` : '–';
        if (g?.memTotal)
            this._setBar(this._vramBar, g.memUsed / g.memTotal, `${(g.memUsed / 1024).toFixed(1)} / ${(g.memTotal / 1024).toFixed(1)} GiB`);

        if (this.menu.isOpen)
            this._gpuGraph.queue_repaint();
    }

    _updateLabel() {
        // Panel shows only temp + usage; clock and power live in the menu
        const set = (l, {temp, usage}) => {
            l.text = `${temp != null ? `${Math.round(temp)}°` : '–'} ${usage != null ? `${Math.round(usage)}%` : '–'}`;
            l.style_class = `cpu-mon-label ${temp != null ? `cm-${tempLevel(temp)}` : ''}`;
        };
        set(this._cpuLabel, this._cpuNow);
        this._ramLabel.text = `${this._mem ? Math.round(this._mem.percent) : '–'}%`;
        if (this._gpuLabel)
            set(this._gpuLabel, this._gpu ?? {});
    }

    // ── Drawing ─────────────────────────────────────────────────────────

    _drawBar(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const fg = fgColor(area);
        roundedRect(cr, 0, 0, w, h, h / 2);
        cr.setSourceRGBA(...fg, 0.12);
        cr.fill();
        const f = area._fraction;
        if (f > 0) {
            roundedRect(cr, 0, 0, Math.max(h, w * f), h, h / 2);
            cr.setSourceRGBA(...(f >= 0.9 ? [0.973, 0.443, 0.443] : f >= 0.7 ? [0.984, 0.749, 0.141] : COLORS.usage), 1);
            cr.fill();
        }
        cr.$dispose();
    }

    _drawGraph(area, history, maxFreq) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const fg = fgColor(area);

        roundedRect(cr, 0, 0, w, h, 8);
        cr.setSourceRGBA(...fg, 0.05);
        cr.fillPreserve();
        cr.clip();

        cr.setSourceRGBA(...fg, 0.08);
        cr.setLineWidth(1);
        for (const f of [0.25, 0.5, 0.75]) {
            cr.moveTo(0, Math.round(h * f) + 0.5);
            cr.lineTo(w, Math.round(h * f) + 0.5);
        }
        cr.stroke();

        const pad = 4;
        const series = [
            ['freq', s => s.freq != null ? s.freq / maxFreq : null],
            ['usage', s => s.usage != null ? s.usage / 100 : null],
            ['temp', s => s.temp != null ? (s.temp - 20) / 80 : null],
        ];
        const step = w / (HISTORY - 1);
        const offset = HISTORY - history.length;
        cr.setLineWidth(1.75);
        cr.setLineJoin(1); // round
        for (const [key, norm] of series) {
            const pts = [];
            history.forEach((s, i) => {
                const v = norm(s);
                pts.push(v == null ? null : [(offset + i) * step, pad + (1 - Math.max(0, Math.min(1, v))) * (h - 2 * pad)]);
            });
            // Soft area fill under usage line
            if (key === 'usage') {
                const valid = pts.filter(Boolean);
                if (valid.length > 1) {
                    cr.moveTo(valid[0][0], h);
                    valid.forEach(([x, y]) => cr.lineTo(x, y));
                    cr.lineTo(valid[valid.length - 1][0], h);
                    cr.closePath();
                    cr.setSourceRGBA(...COLORS.usage, 0.15);
                    cr.fill();
                }
            }
            cr.setSourceRGB(...COLORS[key]);
            let started = false;
            for (const pt of pts) {
                if (!pt) {
                    started = false;
                    continue;
                }
                if (started)
                    cr.lineTo(...pt);
                else
                    cr.moveTo(...pt);
                started = true;
            }
            cr.stroke();
        }
        cr.$dispose();
    }

    destroy() {
        this._destroyed = true;
        writeJson(STATE_PATH, this._energy);
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = null;
        }
        super.destroy();
    }
});

export default class CpuMonitorExtension extends Extension {
    enable() {
        this._indicator = new CpuIndicator(this.path);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
        this._indicator.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._indicator._config = loadConfig();
                this._indicator._cpuGraph.queue_repaint();
                this._indicator._gpuGraph?.queue_repaint();
            }
        });
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
