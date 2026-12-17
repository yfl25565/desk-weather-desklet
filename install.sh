#!/bin/bash
# ./install.sh           安裝或更新
# ./install.sh --remove  移除
set -euo pipefail
uuid=desk-weather@local
pos=25:350      # 第一次安裝時放在桌面的哪裡
dest="$HOME/.local/share/cinnamon/desklets/$uuid"
src="$(cd "$(dirname "$0")" && pwd)/$uuid"

set_enabled() {
    python3 - "$uuid" "$1" "$pos" <<'PY'
import sys
from gi.repository import Gio
uuid, action, pos = sys.argv[1:]
s = Gio.Settings.new("org.cinnamon")
items = list(s.get_strv("enabled-desklets"))
mine = [i for i in items if i.startswith(uuid + ":")]
if action == "add" and not mine:
    n = s.get_int("next-desklet-id")
    s.set_int("next-desklet-id", n + 1)
    s.set_strv("enabled-desklets", items + [f"{uuid}:{n}:{pos}"])
elif action == "remove" and mine:
    s.set_strv("enabled-desklets", [i for i in items if i not in mine])
Gio.Settings.sync()
PY
}

if [ "${1:-}" = --remove ]; then
    set_enabled remove
    rm -rf "$dest" "$HOME/.config/cinnamon/spices/$uuid"
    echo "已移除"
    exit
fi

# Cinnamon 升級設定時，會把剛好等於上下限的值（例如圓角 0）重設成預設值，所以更新後要還原
settings() {
    python3 - "$uuid" "$1" "$2" <<'PY'
import glob, hashlib, json, os, subprocess, sys, time
uuid, action, backup = sys.argv[1:]
folder = os.path.expanduser("~/.config/cinnamon/spices/" + uuid)
if action == "save":
    files = {p: json.load(open(p)) for p in glob.glob(folder + "/*.json")}
    json.dump(files, open(backup, "w"))
    sys.exit()
schema = os.path.expanduser(f"~/.local/share/cinnamon/desklets/{uuid}/settings-schema.json")
checksum = hashlib.md5(open(schema, "rb").read()).hexdigest()
deadline = time.time() + 15


def load_upgraded(path):
    """等 Cinnamon 把設定檔升級成新版再讀；重新載入有時要好幾秒。"""
    while True:
        try:
            data = json.load(open(path))
            if data.get("__md5__") == checksum or time.time() > deadline:
                return data
        except ValueError:      # 正在寫入
            if time.time() > deadline:
                raise
        time.sleep(0.2)


for path, old in json.load(open(backup)).items():
    if not os.path.exists(path):
        continue
    new, changed = load_upgraded(path), False
    for key, item in old.items():
        if not isinstance(item, dict) or "value" not in item or key not in new:
            continue
        if new[key].get("type") == item.get("type") and new[key].get("value") != item["value"]:
            new[key]["value"], changed = item["value"], True
    if changed:
        json.dump(new, open(path, "w"), ensure_ascii=False, indent=4)
        instance = os.path.basename(path)[:-len(".json")]
        subprocess.run(["gdbus", "call", "--session", "-d", "org.Cinnamon", "-o", "/org/Cinnamon",
                        "-m", "org.Cinnamon.updateSetting", uuid, instance, "", ""], stdout=subprocess.DEVNULL)
PY
}

# Cinnamon 偶爾會卸下舊版後就停住，組件從桌面消失也不報錯，所以要等到它通知載入完成，沒有就再試。
# 不能一直去問組件在不在：還沒載入時，詢問會在 Cinnamon 裡出錯，可能打斷正在進行的載入
reload() {
    python3 - "$uuid" <<'PY' || { echo "Cinnamon 沒有載入新版，請按 Alt+F2 輸入 r 重新啟動 Cinnamon" >&2; exit 1; }
import sys
from gi.repository import Gio, GLib
uuid, name, path = sys.argv[1], "org.Cinnamon", "/org/Cinnamon"
bus, loop, done = Gio.bus_get_sync(Gio.BusType.SESSION), GLib.MainLoop(), []


def on_added(*args):
    success, added = args[5].unpack()
    if added == uuid:
        done.append(success)
        loop.quit()


bus.signal_subscribe(name, name, "XletAddedComplete", path, None, Gio.DBusSignalFlags.NONE, on_added)
for _ in range(3):
    bus.call_sync(name, path, name, "ReloadXlet", GLib.Variant("(ss)", (uuid, "DESKLET")),
                  None, Gio.DBusCallFlags.NONE, -1, None)
    timer = GLib.timeout_add_seconds(8, loop.quit)
    loop.run()
    if done:
        sys.exit(0 if done[-1] else 1)
sys.exit(1)
PY
}

backup="$(mktemp)"
trap 'rm -f "$backup"' EXIT
settings save "$backup"
mkdir -p "$dest"
cp "$src"/* "$dest/"
if gsettings get org.cinnamon enabled-desklets | grep -q "'$uuid:"; then
    # 已經在桌面上：重新載入新版
    reload
    settings restore "$backup"
else
    # 加進清單後 Cinnamon 會自己載入
    set_enabled add
fi
echo "已安裝到桌面，可以拖曳"
