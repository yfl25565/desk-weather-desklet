const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Graphene = imports.gi.Graphene;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const Desklet = imports.ui.desklet;
const DeskletManager = imports.ui.deskletManager;
const Main = imports.ui.main;
const Settings = imports.ui.settings;
const Weather = require("./weather");
const Icons = require("./icons");

const WIDTH = 270;
const PADDING = 14;
const ZOOM = 2;         // 點一下放大幾倍
const GRID = 10;        // 組件寬高進位到這個的倍數，方便排版
const DAYS = [5, 7];    // 小卡片和放大頁各顯示幾天
const HOURS = 24;       // 逐時圖畫幾小時
const SLOT = 3;         // 每幾小時標一次數字
const REFRESH = 15;     // 幾分鐘更新一次
const RELOCATE = 180;   // 自動定位時，幾分鐘重新定位一次
const STALE = 120;      // 資料超過幾分鐘沒更新時提醒
const KEY_REPEAT = 150;     // 按住方向鍵時最快多久換一天（毫秒）
const MOVE = 450;       // 元件移動的動畫長度（毫秒）
const STAGGER = 220;    // 依序出現的元件，最後一個比第一個晚多久（毫秒）
const INK = "#efefef";
const INK_2 = "#9c9c9c";
const LINE = "#383838";
const ALERT = "#fbb315";        // 只用於警示
const HEAT = "#e0703a";
const RAIN = "#338ced";

const degrees = n => `${Math.round(n)}°`;
const percent = n => n === null || n === undefined ? "—" : `${Math.round(n)}%`;

// 風速（km/h）-> 蒲福風級
function windLevel(speed) {
    const limits = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
    const level = limits.findIndex(limit => speed < limit);
    return level < 0 ? 12 : level;
}

function uvLevel(uv) {
    return uv < 3 ? "低" : uv < 6 ? "中" : uv < 8 ? "高" : uv < 11 ? "很高" : "極高";
}

// 量過大小的文字換內容後，寬度會停在舊的長度，要另外請它重新排版
function setText(label, text) {
    if (label.get_text() === text) return;
    label.set_text(text);
    label.clutter_text.queue_relayout();
}

class WeatherDesklet extends Desklet.Desklet {
    constructor(metadata, deskletId) {
        super(metadata, deskletId);
        this._client = new Weather.Client();
        this._timer = 0;
        this._typing = 0;       // 城市打完字才去查
        this._place = null;     // {name, latitude, longitude, detected}
        this._locatedAt = 0;    // 上次嘗試定位的時間（毫秒）
        this._campus = false;   // 連的是 IP 看不出位置的學術網路
        this._moving = 0;       // 換了網路，等它穩定後重新定位
        this._data = null;      // 最新的天氣
        this._dataAt = 0;       // 什麼時候讀到的（毫秒）
        this._problem = null;   // 讀不到時要顯示的原因
        this._request = 0;      // 只採用最後一次查詢的結果
        this._busy = false;
        this._day = null;       // 放大頁選了哪一天，沒選就是接下來 24 小時
        this._zoom = 1;         // 正在畫的內容要放大幾倍
        this._small = [0, 0];   // 縮回時的 [寬, 高]
        this._expanded = false;
        this._timeline = null;  // 元件正在移動時的計時器
        this._morph = null;     // 逐時圖正在變形時的計時器
        this._dirty = false;    // 動畫期間有新資料，播完再更新
        this._home = null;      // 放大時為了不超出螢幕而移動前的位置
        this._columns = [];     // 放大頁可以點的 [日期, 元件]

        this.settings = new Settings.DeskletSettings(this, metadata.uuid, deskletId);
        this.settings.bind("city", "city", () => {
            if (!this._place || !this._place.detected) this._onCityChanged();      // 定位中就用不到
        });
        this.settings.bind("auto", "auto", () => this._onCityChanged());
        this.settings.bind("scale", "scale", () => this._build());
        this.settings.bind("opacity", "opacity", () => this._build());

        this.setHeader("天氣");
        this._stack = new St.Widget({ layout_manager: new Clutter.FixedLayout() });
        this._backdrop = new St.Widget({ visible: false });
        this._frame = new St.BoxLayout({ vertical: true });                     // 小卡片
        this._detail = new St.BoxLayout({ vertical: true, visible: false });    // 放大頁
        for (const layer of [this._backdrop, this._frame, this._detail]) this._stack.add_actor(layer);
        this.setContent(this._stack);
        this.actor.connect("key-press-event", (actor, event) => this._onKey(event));
        this._lastKey = 0;      // 上次用方向鍵換天的時間
        this._typingWindow = null;  // 放大前正在打字的視窗
    }

    on_desklet_added_to_desktop() {
        // Cinnamon 重新載入後不會馬上接收點擊，要主動請它更新
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            DeskletManager.mouseTrackEnabled = -1;
            DeskletManager.checkMouseTracking();
            return GLib.SOURCE_REMOVE;
        });
        this._build();
        this._load();
        // 每分鐘看一次，而不是等 15 分鐘，這樣電腦睡醒或網路恢復後很快就會更新
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            if (this._problem || this._age() >= REFRESH) this._load();
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
        this._network = Gio.NetworkMonitor.get_default();
        this._networkId = this._network.connect("network-changed", (monitor, available) => {
            if (!available) return;
            if (this._problem) this._load();
            if (this.auto) this._onNetworkChanged();
        });
    }

    on_desklet_removed() {
        this._removed = true;
        for (const id of [this._timer, this._typing, this._moving]) if (id) GLib.source_remove(id);
        if (this._networkId) this._network.disconnect(this._networkId);
        this._client.destroy();
        this._stopMotion();
        this._stopMorph();
        this._releaseKeys();
        this.actor.remove_all_transitions();
        this._goHome();
        // 重新載入時，新組件會比這裡先登記好設定；finalize 會把它一起刪掉，所以要放回去
        const registered = Main.settingsManager.uuids[this.metadata.uuid];
        const current = registered[this.settings.instanceId];
        this.settings.finalize();
        if (current !== this.settings) registered[this.settings.instanceId] = current;
    }

    on_desklet_clicked(event) {
        if (this._timeline) return;
        if (!this._expanded) {
            this._expand();
            return;
        }
        this._grabKeys();       // 中途點過別的視窗的話，鍵盤已經跟過去了
        const source = event && event.get_source();
        const column = source && this._columns.find(([, actor]) => actor === source || actor.contains(source));
        if (column) this._pickDay(column[0]);
        else this._collapse();
    }

    // ---- 資料 ----

    _age() {
        return (Date.now() - this._dataAt) / 60000;
    }

    // 可能換了地方。連上網路時會連續通知好幾次，所以等幾秒再定位
    _onNetworkChanged() {
        if (this._moving) GLib.source_remove(this._moving);
        this._moving = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
            this._moving = 0;
            this._locatedAt = 0;
            this._load();
            return GLib.SOURCE_REMOVE;
        });
    }

    // 定位不到就沿用上次的位置，從來沒定位到過才用設定的城市。
    // 在學術網路上 IP 看不出位置，改用設定的城市
    async _locate() {
        if (this.auto && Date.now() - this._locatedAt >= RELOCATE * 60000) {
            this._locatedAt = Date.now();
            try {
                const place = await this._client.detect();
                this._campus = !place;
                if (place) return place;
            } catch (e) {
                global.log("desk-weather: " + e.message);
                if (!this._place || !this._place.detected) this._locatedAt = 0;     // 下次更新時再試
            }
        }
        if (this.auto && this._campus && (!this._place || this._place.detected)) return this._client.locate(this.city);
        return this._place || this._client.locate(this.city);
    }

    _onCityChanged() {
        if (this._typing) GLib.source_remove(this._typing);
        this._typing = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
            this._typing = 0;
            this._place = null;
            this._locatedAt = 0;
            this._data = null;
            this._problem = null;
            this._day = null;
            this._busy = false;     // 前一個城市還沒查完也不等了
            this._refresh();
            this._load();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _load() {
        if (this._busy || this._removed) return;
        this._busy = true;
        const request = ++this._request, isOld = () => this._removed || request !== this._request;
        let problem = null;
        try {
            const place = await this._locate();
            if (isOld()) return;
            const old = this._place;
            if (place && old && (place.latitude !== old.latitude || place.longitude !== old.longitude)) this._data = null;
            this._place = place;
            if (place) {
                const data = await this._client.forecast(place);
                if (isOld()) return;
                this._data = data;
                this._dataAt = Date.now();
            } else {
                problem = `找不到「${this.city.trim()}」`;
            }
        } catch (e) {
            if (isOld()) return;
            problem = "連不上天氣服務";
            global.log("desk-weather: " + e.message);
        }
        this._busy = false;
        this._problem = problem;
        this._refresh();
    }

    // 那個城市現在的時間，格式和資料裡的一樣
    _localTime() {
        return new Date(Date.now() + this._data.offset * 1000).toISOString().slice(0, 16);
    }

    // 從今天開始的每一天
    _days() {
        if (!this._data) return [];
        const today = this._localTime().slice(0, 10);
        return this._data.days.filter(day => day.date >= today);
    }

    _dayName(date) {
        if (date === this._localTime().slice(0, 10)) return "今天";
        return "週" + "日一二三四五六"[new Date(date + "T00:00:00Z").getUTCDay()];
    }

    // 逐時圖要畫的小時：選了某天就是那一天，不然從現在開始
    _hours() {
        if (!this._data) return [];
        const from = this._day ? `${this._day}T00:00` : this._localTime().slice(0, 13) + ":00";
        const start = this._data.hours.findIndex(hour => hour.time >= from);
        return start < 0 ? [] : this._data.hours.slice(start, start + HOURS);
    }

    // ---- 畫面 ----

    _px(n) {
        return Math.round(n * this.scale * this._zoom);
    }

    _label(text, size, color = INK, extra = "") {
        return new St.Label({
            text,
            y_align: Clutter.ActorAlign.CENTER,
            style: `font-size: ${this._px(size)}px; color: ${color}; ${extra}`,
        });
    }

    // 左右兩端對齊的一列
    _row(left, right, marginTop = 0) {
        const row = new St.BoxLayout({ style: `margin-top: ${this._px(marginTop)}px;` });
        row.add(left, { expand: true, x_fill: false, x_align: St.Align.START });
        row.add(right, { expand: false, x_align: St.Align.END });
        return row;
    }

    // 前面帶色點的標題
    _dotLabel(text, color, size, key) {
        const box = new St.BoxLayout(), dot = this._px(8);
        box.add(this._tag(new St.Bin({
            style: `width: ${dot}px; height: ${dot}px; border-radius: ${dot / 2}px;` +
                `background-color: ${color}; margin-right: ${this._px(6)}px;`,
        }), "box", `${key}:dot`), { y_fill: false, y_align: St.Align.MIDDLE });
        box.add_actor(this._tag(this._label(text, size), "text", `${key}:name`));
        return box;
    }

    _icon(size, kind, night, key) {
        const area = new St.DrawingArea({ style: `width: ${this._px(size)}px; height: ${this._px(size)}px;` });
        area.connect("repaint", () => {
            const cr = area.get_context(), [width, height] = area.get_surface_size();
            Icons.draw(cr, Math.min(width, height), kind, night);
            cr.$dispose();
        });
        return this._tag(area, "box", key);
    }

    // 有新資料或過了一個小時：把目前的頁面重畫。大小固定，不會跳動
    _refresh() {
        if (this._removed) return;
        if (this._timeline) {
            this._dirty = true;
            return;
        }
        this._dirty = false;
        if (this._day && !this._days().some(day => day.date === this._day)) this._day = null;
        this._frame.show();         // 放大時小卡片是藏起來的，要先顯示才量得準
        this._buildSmall();
        if (!this._expanded) return;
        this._frame.hide();
        this._buildDetail();
    }

    _build() {
        if (this._removed || !this._frame.get_stage()) return;      // 還沒放上桌面，量不到高度
        if (this._expanded) this._finishCollapse();
        this._buildSmall();
    }

    // 城市名稱旁邊的字：平常是更新時間，有問題時說明原因
    _status() {
        if (!this._data) return [this._problem || "讀取中…", !!this._problem];
        const time = this._data.now.time.slice(11);
        const isAway = this._data.offset !== GLib.DateTime.new_now_local().get_utc_offset() / 1e6;
        if (this._age() >= STALE) return [`⚠ ${time} 之後沒有更新`, true];
        const source = !this.auto ? "" : this._place.detected ? "自動定位 · " : this._campus ? "學術網路 · " : "定位不到 · ";
        return [source + (isAway ? `當地 ${time}` : `${time} 更新`), false];
    }

    _buildSmall() {
        const page = this._frame;
        page.destroy_all_children();
        const padding = this._px(PADDING);
        // 內容的寬度，讓加上左右內距後的總寬是 GRID 的倍數
        const inner = Math.ceil((this._px(WIDTH) + 2 * padding) / GRID) * GRID - 2 * padding;
        const setStyle = (top, bottom) => {
            page.style = `padding: ${top}px ${padding}px ${bottom}px; border-radius: ${this._px(12)}px;` +
                `background-color: rgba(25, 25, 25, ${this.opacity});`;
        };
        setStyle(padding, padding);
        this._titleRow(page, 14, 11, inner, null);
        this._summary(page, 62, 40, 14, 12, 8, false);
        this._dayStrip(page, inner, DAYS[0], 30, 12, 11);

        const [, height] = page.get_preferred_height(-1);
        const extra = Math.ceil(height / GRID) * GRID - height, top = Math.floor(extra / 2);
        setStyle(padding + top, padding + extra - top);
        this._small = [inner + 2 * padding, height + extra];
        if (!this._expanded) this._stack.set_size(...this._small);
    }

    _buildDetail() {
        const page = this._detail;
        const [width, height] = this._small.map(length => Math.round(length * this._expandedZoom));
        this._stopMorph();
        page.destroy_all_children();
        page.set_size(-1, -1);      // 取消固定大小，才量得到內容的高度
        this._zoom = this._expandedZoom / ZOOM;     // 螢幕放不下兩倍時，內容也一起縮
        const padding = this._px(PADDING * ZOOM), inner = width - 2 * padding;
        this._backdrop.style = `border-radius: ${this._px(12 * ZOOM)}px; background-color: rgb(25, 25, 25);`;
        page.style = `padding: ${padding}px;`;

        this._titleRow(page, 20, 12, inner, this._label("✕", 18, INK_2, `margin-left: ${this._px(14)}px; font-weight: bold;`));
        this._summary(page, 76, 50, 18, 13, 4, true);
        const plot = this._hourly(page, inner);
        this._dayStrip(page, inner, DAYS[1], 34, 13, 12);

        // 逐時圖用掉剩下的高度
        plot.style = "height: 0px;";
        const rest = height - page.get_preferred_height(width)[1];
        this._zoom = 1;
        this._sizePlot(plot, Math.max(40, rest));
        page.set_size(width, height);
        this._backdrop.set_size(width, height);
        this._stack.set_size(width, height);
    }

    _titleRow(page, titleSize, noteSize, inner, close) {
        const [status, alert] = this._status();
        const name = this._place ? this._place.name : this.city.trim() || "天氣";
        const title = this._label(name, titleSize, INK, `font-weight: bold; max-width: ${Math.round(inner * 0.5)}px;`);
        const right = new St.BoxLayout();
        right.add_actor(this._tag(this._label(status, noteSize, alert ? ALERT : INK_2), "text", "status"));
        if (close) right.add_actor(close);
        const row = this._row(this._tag(title, "text", "title"), right);
        row.style = `height: ${this._px(titleSize * 1.6)}px;`;      // 中英文的高度不同，固定下來
        page.add_actor(row);
    }

    // 現在的天氣：圖示、溫度，旁邊是說明
    _summary(page, iconSize, tempSize, textSize, noteSize, marginTop, large) {
        const now = this._data && this._data.now, [today] = this._days();
        const [kind, text] = now ? Weather.describe(now.code) : ["cloudy", "—"];
        const row = new St.BoxLayout({ style: `margin-top: ${this._px(marginTop)}px; height: ${this._px(Math.max(iconSize, tempSize * 1.4))}px;` });
        const middle = { y_fill: false, y_align: St.Align.MIDDLE };
        const icon = this._icon(iconSize, kind, !!now && now.night, "icon");
        if (!now) icon._faint = true;
        icon.opacity = now ? 255 : 60;
        row.add(icon, middle);
        row.add(this._tag(this._label(now ? degrees(now.temp) : "—", tempSize, INK, `font-weight: bold; margin-left: ${this._px(10)}px;`), "text", "temp"), middle);

        const lines = [[text, textSize, INK, "font-weight: bold;", "text"],
            [today ? `${degrees(today.low)} – ${degrees(today.high)}` : " ", noteSize, INK_2, "", "range"],
            [today ? `降雨 ${percent(today.rain)}` : " ", noteSize, INK_2, "", "rain"]];
        const column = list => {
            const box = new St.BoxLayout({ vertical: true, style: `margin-left: ${this._px(large ? 26 : 14)}px;` });
            for (const [line, size, color, extra, key] of list)
                box.add_actor(this._tag(this._label(line, size, color, `height: ${this._px(size * 1.5)}px; ${extra}`), "text", key));
            row.add(box, middle);
        };
        column(lines);
        if (large) {
            const note = (line, key) => [now ? line() : " ", noteSize, INK_2, "", key];
            column([note(() => `體感 ${degrees(now.feels)}`, "feels"), note(() => `濕度 ${percent(now.humidity)}`, "humidity"),
                note(() => `風 ${windLevel(now.wind)} 級 · ${Math.round(now.wind)} km/h`, "wind")]);
            column([note(() => today ? `日出 ${today.sunrise}` : " ", "sunrise"), note(() => today ? `日落 ${today.sunset}` : " ", "sunset"),
                note(() => today && today.uv !== null ? `紫外線 ${Math.round(today.uv)} · ${uvLevel(today.uv)}` : " ", "uv")]);
        }
        page.add_actor(row);
    }

    // 未來幾天並排。放大頁的可以點，也多一行降雨機率
    _dayStrip(page, inner, count, iconSize, nameSize, noteSize) {
        const large = count === DAYS[1], days = this._days(), width = Math.floor(inner / count);
        const strip = new St.BoxLayout({ style: `margin-top: ${this._px(12)}px;` });
        if (large) this._columns = [];
        const center = { x_fill: false, x_align: St.Align.MIDDLE };
        for (let i = 0; i < count; i++) {
            const day = days[i];
            const column = new St.BoxLayout({ vertical: true, reactive: large && !!day, track_hover: large && !!day });
            const line = (text, size, color, key, extra = "") => column.add(
                this._tag(this._label(text, size, color, `height: ${this._px(size * 1.5)}px; ${extra}`), "text", `day${i}:${key}`), center);
            line(day ? this._dayName(day.date) : " ", nameSize, i ? INK_2 : INK, "name");
            const icon = this._icon(iconSize, day ? Weather.describe(day.code)[0] : "cloudy", false, `day${i}:icon`);
            icon.opacity = day ? 255 : 60;
            if (!day) icon._faint = true;
            column.add(icon, center);
            line(day ? `${degrees(day.low)} ${degrees(day.high)}` : " ", nameSize, INK, "temp");
            // 水滴加上降雨機率
            const rain = new St.BoxLayout({ style: `height: ${this._px(noteSize * 1.5)}px;` }), drop = this._icon(noteSize, "drop", false, `day${i}:drop`);
            rain.add(drop, { y_fill: false, y_align: St.Align.MIDDLE });
            rain.add_actor(this._tag(this._label(day ? percent(day.rain) : " ", noteSize, INK_2), "text", `day${i}:rain`));
            drop.visible = !!day;
            column.add(rain, center);
            if (large) {
                column._paint = () => {
                    const alpha = day && day.date === this._day ? 0.13 : column.hover ? 0.07 : 0;
                    column.style = `width: ${width}px; padding: ${pad}px 0; border-radius: ${radius}px;` +
                        `background-color: rgba(255, 255, 255, ${alpha});`;
                };
                const pad = this._px(5), radius = this._px(8);
                column.connect("notify::hover", column._paint);
                column._paint();
                if (day) this._columns.push([day.date, column]);
            } else {
                column.style = `width: ${width}px;`;
            }
            strip.add_actor(column);
        }
        page.add_actor(strip);
    }

    // ---- 逐時圖 ----

    _hourly(page, inner) {
        const row = new St.BoxLayout({ style: `margin-top: ${this._px(10)}px; height: ${this._px(20)}px;` });
        this._plotTitle = this._label(" ", 13, INK);
        row.add(this._plotTitle, { expand: true, x_fill: false, x_align: St.Align.START });
        row.add_actor(this._dotLabel("溫度", HEAT, 11, "legend:heat"));
        row.add_actor(new St.Bin({ style: `width: ${this._px(14)}px;` }));
        row.add_actor(this._dotLabel("降雨機率", RAIN, 11, "legend:rain"));
        page.add_actor(row);

        // 由上到下：溫度曲線、降雨的橫列、幾點
        const plot = new St.Widget({ layout_manager: new Clutter.FixedLayout() }), slots = HOURS / SLOT;
        const line = size => this._px(size * 1.5);
        plot._area = new St.DrawingArea();
        plot._stroke = Math.max(1, this._px(2));
        plot._sizes = { width: inner, slot: inner / slots, label: line(12), small: line(11), bars: this._px(26), gap: this._px(5), radius: this._px(3) };
        plot.add_actor(this._tag(plot._area, "box", "plot"));
        const labels = (size, color) => Array.from({ length: slots }, () => {
            const label = this._label(" ", size, color);
            plot.add_actor(label);
            return label;
        });
        plot._temps = labels(12, INK);
        plot._rains = labels(11, INK_2);
        plot._hours = labels(11, INK_2);
        plot._area.connect("repaint", () => {
            const cr = plot._area.get_context();
            if (plot._shape) this._drawPlot(cr, plot, plot._shape);
            cr.$dispose();
        });
        page.add_actor(plot);
        this._plot = plot;
        return plot;
    }

    _sizePlot(plot, height) {
        const { width, small, bars, gap, label } = plot._sizes;
        plot.style = `width: ${width}px; height: ${height}px;`;
        plot._area.style = `width: ${width}px; height: ${height}px;`;
        // 降雨的底線，和溫度曲線的上下範圍
        plot._base = height - small - gap;
        plot._low = plot._base - bars - small - gap;
        plot._high = label + gap;
        this._showHours(this._shape());
    }

    // 曲線和橫條的高度，都換算成 0 到 1
    _shape() {
        const hours = this._hours(), temps = hours.map(hour => hour.temp);
        const least = Math.min(...temps), most = Math.max(...temps), spread = Math.max(4, most - least), middle = (least + most) / 2;
        const slots = Array.from({ length: HOURS / SLOT }, (_, i) => hours.slice(i * SLOT, (i + 1) * SLOT));
        return {
            temps: temps.map(temp => 0.5 + (temp - middle) / spread),
            rains: slots.map(slot => Math.max(0, ...slot.map(hour => hour.rain || 0)) / 100),
            labels: slots.map(slot => slot.length ? {
                temp: degrees(slot[0].temp), hour: `${Number(slot[0].time.slice(11, 13))} 時`,
                rain: percent(slot.every(hour => hour.rain === null) ? null : Math.max(...slot.map(hour => hour.rain || 0))),
            } : null),
        };
    }

    _pointX(plot, i) {
        return (i + SLOT / 2) * plot._sizes.width / HOURS;
    }

    _showHours(shape) {
        const plot = this._plot, { slot } = plot._sizes;
        let title = this._data ? "接下來 24 小時" : " ";
        if (this._day) title = `${this._dayName(this._day)} ${Number(this._day.slice(5, 7))}/${Number(this._day.slice(8))}`;
        setText(this._plotTitle, title);
        shape.labels.forEach((label, i) => {
            for (const [list, key] of [[plot._temps, "temp"], [plot._rains, "rain"], [plot._hours, "hour"]]) {
                setText(list[i], label ? label[key] : " ");
                list[i]._left = Math.round((i + 0.5) * slot - list[i].get_preferred_width(-1)[1] / 2);
            }
        });
        this._placeHours(shape);
    }

    // 依曲線目前的形狀擺放數字
    _placeHours(shape) {
        const plot = this._plot, { label, small, bars, gap } = plot._sizes;
        plot._shape = shape;
        for (let i = 0; i < HOURS / SLOT; i++) {
            const temp = shape.temps[i * SLOT];
            plot._temps[i].set_position(plot._temps[i]._left, Math.round(temp === undefined ? 0 : this._pointY(plot, shape, i * SLOT) - label - gap / 2));
            plot._rains[i].set_position(plot._rains[i]._left, Math.round(plot._base - bars * shape.rains[i] - small));
            plot._hours[i].set_position(plot._hours[i]._left, plot._base + gap);
        }
        plot._area.queue_repaint();
    }

    _pointY(plot, shape, i) {
        return plot._low - (plot._low - plot._high) * shape.temps[i];
    }

    _drawPlot(cr, plot, shape) {
        const { width, slot, bars, radius } = plot._sizes;
        const set = (color, alpha = 1) => {
            const [, c] = Clutter.Color.from_string(color);
            cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, alpha);
        };
        // 降雨機率：底線上的橫條，上面兩角是圓的
        const barWidth = Math.round(slot * 0.5);
        set(RAIN);
        shape.rains.forEach((rain, i) => {
            const height = bars * rain, r = Math.min(radius, height), x = Math.round((i + 0.5) * slot - barWidth / 2), y = plot._base - height;
            if (height < 1) return;
            cr.moveTo(x, plot._base);
            cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
            cr.arc(x + barWidth - r, y + r, r, 1.5 * Math.PI, 2 * Math.PI);
            cr.lineTo(x + barWidth, plot._base);
            cr.closePath();
            cr.fill();
        });
        cr.setLineWidth(1);
        set(LINE);
        cr.moveTo(0, plot._base + 0.5);
        cr.lineTo(width, plot._base + 0.5);
        cr.stroke();

        // 最後一個點會超出右邊，所以少畫一個
        const points = shape.temps.slice(0, HOURS - 1).map((_, i) => [this._pointX(plot, i), this._pointY(plot, shape, i)]);
        if (points.length < 2) return;
        cr.setLineWidth(plot._stroke);
        cr.setLineJoin(1);
        cr.setLineCap(1);
        set(HEAT);
        points.forEach(([x, y]) => cr.lineTo(x, y));
        cr.stroke();
        points.forEach(([x, y], i) => {
            if (i % SLOT) return;
            cr.arc(x, y, plot._stroke * 1.6, 0, 2 * Math.PI);
            cr.fill();
        });
    }

    // 點某一天，曲線變形成那天的樣子；再點一次回到接下來 24 小時
    _pickDay(date) {
        const from = this._plot._shape;
        this._stopMorph();
        this._day = this._day === date ? null : date;
        for (const [, column] of this._columns) column._paint();
        const to = this._shape();
        this._showHours(to);
        if (!Main.animations_enabled || from.temps.length !== to.temps.length) return;
        const mix = (a, b, t) => b.map((value, i) => a[i] + (value - a[i]) * t);
        this._placeHours({ ...to, temps: from.temps, rains: from.rains });
        const morph = this._morph = new Clutter.Timeline({ duration: MOVE });
        morph.set_progress_mode(Clutter.AnimationMode.EASE_IN_OUT_CUBIC);
        morph.connect("new-frame", () => {
            const t = morph.get_progress();
            this._placeHours({ ...to, temps: mix(from.temps, to.temps, t), rains: mix(from.rains, to.rains, t) });
        });
        morph.connect("completed", () => {
            this._stopMorph();
            this._placeHours(to);
        });
        this._keepDrawing(true);
        morph.start();
    }

    // 放大時讓鍵盤輸入到組件。不鎖住畫面，點別的視窗鍵盤就跟著過去
    _grabKeys() {
        if (Main.modalCount) return;
        if (!this._hasKeys()) {
            this._typingWindow = global.display.focus_window;
            global.set_stage_input_mode(Cinnamon.StageInputMode.FOCUSED);
        }
        this.actor.grab_key_focus();
    }

    _hasKeys() {
        return global.stage_input_mode === Cinnamon.StageInputMode.FOCUSED && global.stage.get_key_focus() === this.actor;
    }

    // 還給放大前正在打字的視窗
    _releaseKeys() {
        const window = this._typingWindow;
        this._typingWindow = null;
        if (!this._hasKeys()) return;
        global.stage.set_key_focus(null);
        global.set_stage_input_mode(Cinnamon.StageInputMode.NORMAL);
        if (window && window.get_compositor_private() && !window.minimized && window.showing_on_its_workspace() &&
            window.located_on_workspace(global.workspace_manager.get_active_workspace()))
            window.focus(global.get_current_time());
    }

    // 放大頁用左右鍵換天：接下來 24 小時、第一天、第二天…
    _onKey(event) {
        const step = { [Clutter.KEY_Left]: -1, [Clutter.KEY_KP_Left]: -1, [Clutter.KEY_Right]: 1, [Clutter.KEY_KP_Right]: 1 }[event.get_key_symbol()];
        if (!step || !this._expanded) return Clutter.EVENT_PROPAGATE;
        const dates = [null, ...this._columns.map(([date]) => date)];
        const next = dates.indexOf(this._day) + step, now = event.get_time();
        if (!this._timeline && this._plot && next >= 0 && next < dates.length && now - this._lastKey >= KEY_REPEAT) {
            this._lastKey = now;
            this._pickDay(dates[next] === null ? this._day : dates[next]);   // 再選一次同一天就是取消
        }
        return Clutter.EVENT_STOP;
    }

    _stopMorph() {
        if (!this._morph) return;
        this._morph.stop();
        this._morph = null;
        this._keepDrawing(false);
    }

    // ---- 放大與縮回 ----

    _workArea() {
        const monitor = Main.layoutManager.findMonitorForActor(this.actor);
        return global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
    }

    _keepOnScreen(width, height) {
        const area = this._workArea(), from = [this.actor.x, this.actor.y];
        const to = [Math.max(area.x, Math.min(from[0], area.x + area.width - Math.round(width))),
            Math.max(area.y, Math.min(from[1], area.y + area.height - Math.round(height)))];
        if (to[0] === from[0] && to[1] === from[1]) return;
        this.actor.set_position(...to);
        this._home = { from, to };
    }

    _isAtHomeShift() {
        return !!this._home && this.actor.x === this._home.to[0] && this.actor.y === this._home.to[1];
    }

    // 放大期間被拖走的話就留在新位置
    _goHome() {
        if (this._isAtHomeShift()) this.actor.set_position(...this._home.from);
        this._home = null;
    }

    _expand() {
        const [width, height] = this._small, area = this._workArea();
        this._expandedZoom = Math.min(ZOOM, area.width / width, area.height / height);
        this._expanded = true;
        this._grabKeys();
        this._detail.show();        // 要先顯示，內容的高度才量得準
        this._buildDetail();
        const [x, y] = [this.actor.x, this.actor.y];
        this._keepOnScreen(width * this._expandedZoom, height * this._expandedZoom);
        this.actor.get_parent().set_child_above_sibling(this.actor, null);
        const scale = 1 / this._expandedZoom;
        this._animate(this._frame, this._detail, [scale, x - this.actor.x, y - this.actor.y], [1, 0, 0], () => {
            this._frame.hide();
        });
    }

    _collapse() {
        this._stopMorph();
        this._releaseKeys();
        this._frame.show();
        const [homeX, homeY] = this._isAtHomeShift() ? this._home.from : [this.actor.x, this.actor.y];
        const scale = 1 / this._expandedZoom;
        this._animate(this._detail, this._frame, [1, 0, 0], [scale, homeX - this.actor.x, homeY - this.actor.y], () => this._finishCollapse());
    }

    _finishCollapse() {
        this._stopMotion();
        this._stopMorph();
        this._releaseKeys();
        this._expanded = false;
        this._day = null;
        this._columns = [];
        this._plot = null;
        this._detail.hide();
        this._detail.destroy_all_children();
        this._backdrop.hide();
        this._frame.show();
        this._frame.set_scale(1, 1);
        this.actor.remove_all_transitions();
        this.actor.set({ scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0 });
        this._stack.set_size(...this._small);
        this._goHome();
    }

    // from 和 to 是整張卡片的 [縮放, 水平位移, 垂直位移]，相對於放大後的大小和位置
    _animate(oldPage, newPage, from, to, done) {
        const actor = this.actor, opening = newPage === this._detail;
        // 小卡片跟著放大，這樣一開始和縮回的最後都和原本的畫面完全重疊
        this._frame.set_scale(this._expandedZoom, this._expandedZoom);
        // 小卡片可以半透明，放大後不行，所以墊一層會淡入淡出的底色
        this._backdrop.show();
        this._backdrop.opacity = opening ? 0 : 255;
        this._ease(this._backdrop, { opacity: opening ? 255 : 0 });
        this._move(oldPage, newPage);
        const card = ([scale, x, y]) => ({ scale_x: scale, scale_y: scale, translation_x: x, translation_y: y });
        actor.set(card(from));
        this._ease(actor, card(to));
        this._timeline = new Clutter.Timeline({ duration: Main.animations_enabled ? MOVE + STAGGER + 20 : 1 });
        this._timeline.connect("completed", () => {
            if (this._removed) return;
            this._stopMotion();
            this._frame.set_scale(1, 1);
            actor.remove_all_transitions();
            actor.set(card([1, 0, 0]));
            done();
            if (this._dirty) this._refresh();
            Main.layoutManager.updateChrome();      // 可點擊的範圍要跟著更新
        });
        this._keepDrawing(true);
        this._timeline.start();
    }

    _stopMotion() {
        if (!this._timeline) return;
        this._timeline.stop();
        this._timeline = null;
        this._keepDrawing(false);
    }

    // 和 Cinnamon 內建的動畫一樣，播放期間請它持續更新畫面
    _keepDrawing(on) {
        if (on) {
            Meta.disable_unredirect_for_display(global.display);
            global.begin_work();
        } else {
            Meta.enable_unredirect_for_display(global.display);
            global.end_work();
        }
    }

    _ease(actor, props, delay = 0, duration = MOVE, mode = Clutter.AnimationMode.EASE_IN_OUT_CUBIC) {
        actor.save_easing_state();
        actor.set_easing_duration(Main.animations_enabled ? duration : 0);
        actor.set_easing_delay(delay);
        actor.set_easing_mode(mode);
        actor.set(props);
        actor.restore_easing_state();
    }

    // 標記兩頁之間相對應的元件：key 相同的會從舊位置移到新位置。
    // kind：text 文字、box 方塊或圖
    _tag(actor, kind, key) {
        actor._motion = { kind, key };
        return actor;
    }

    // 頁面上所有會動的元件，和它們現在的位置（以 _stack 為準）
    _parts(page) {
        const parts = [];
        const walk = actor => {
            const isText = actor instanceof St.Label;
            if (!actor._motion && !isText) {
                actor.get_children().forEach(walk);
                return;
            }
            const { kind, key } = actor._motion || { kind: "text", key: null };
            const { x1, y1, x2, y2 } = actor.get_allocation_box(), width = x2 - x1, height = y2 - y1;
            if (!width || !height) return;
            const corner = (x, y) => actor.apply_relative_transform_to_point(this._stack, new Graphene.Point3D({ x, y, z: 0 }));
            const a = corner(0, 0), b = corner(width, height);
            const part = { actor, kind, key, width, height, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
            if (isText) part.font = actor.get_theme_node().get_font().get_size() * part.h / height;
            parts.push(part);
        };
        walk(page);
        return parts;
    }

    // 讓新頁的元件從舊頁相對應的位置出發
    _move(oldPage, newPage) {
        this._stack.get_allocation_box();       // 先排好版才有位置
        const before = this._parts(oldPage), after = this._parts(newPage);
        const byKey = {}, matched = new Set();
        for (const part of before) if (part.key) byKey[part.key] = part;
        const bottom = Math.max(1, ...after.map(part => part.y + part.h));
        const rest = { translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1 };

        for (const part of after) {
            const { actor, kind } = part, unit = part.h / part.height;      // 小卡片本身有放大，位移要換算
            const from = byKey[part.key], wave = STAGGER * Math.min(1, part.y / bottom);
            const opacity = actor._faint ? 60 : 255;        // 還沒有資料時的圖示
            if (from) {
                matched.add(from);
                actor.opacity = opacity;
                if (kind === "text") {
                    // 文字以字級算比例，以左邊和垂直中心對齊
                    const scale = from.font / part.font;
                    actor.set({
                        scale_x: scale, scale_y: scale,
                        translation_x: (from.x - part.x) / unit,
                        translation_y: (from.y + from.h / 2 - part.y - part.h * scale / 2) / unit,
                    });
                } else {
                    actor.set({
                        scale_x: from.w / part.w, scale_y: from.h / part.h,
                        translation_x: (from.x - part.x) / unit, translation_y: (from.y - part.y) / unit,
                    });
                }
                this._ease(actor, rest);
            } else {
                actor.set({ ...rest, translation_y: 30 / unit, opacity: 0 });
                this._ease(actor, { ...rest, opacity }, wave, MOVE, Clutter.AnimationMode.EASE_OUT_CUBIC);
            }
        }
        for (const part of before) {
            if (matched.has(part)) part.actor.opacity = 0;
            else this._ease(part.actor, { opacity: 0 }, 0, MOVE / 2);
        }
    }
}

function main(metadata, deskletId) {
    return new WeatherDesklet(metadata, deskletId);
}
